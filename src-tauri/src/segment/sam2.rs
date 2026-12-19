//! SAM 2.1 Large: Segment Anything 2's largest model, which finds far finer
//! detail than MobileSAM - thin parts, and edges that follow the art.
//!
//! As MobileSAM, an image encoder reads the image once and a decoder turns a
//! click into masks against what it read. Reading a card takes the encoder
//! a third of a second on a graphics card, and several seconds on the
//! processor, so it runs on ONNX Runtime with DirectML - any DirectX 12
//! graphics card - and on the processor only where DirectML cannot be had.
//!
//! The export is Hugging Face's, for Transformers.js:
//! - the encoder takes the image squeezed to 1024 pixels square, as 0 to 1
//!   normalised by ImageNet's mean and spread - SAM 2's own transforms - and
//!   gives its features at three scales;
//! - the decoder takes points in that square, labelled 1 on the object and 0
//!   off it, and gives a small, a middle and a large reading of them at 256
//!   by 256 over the whole image, with how good it expects each to be.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use image::buffer::ConvertBuffer;
use image::imageops::FilterType;
use image::{Rgb32FImage, RgbImage};
use ort::ep;
use ort::session::Session;
use ort::value::{DynValue, Tensor};

use super::model::SAM21_LARGE;
use super::sam::{offered, Candidate, Working, LOW_RES};

/// The side of the square the encoder reads, in pixels.
const INPUT_SIZE: usize = 1024;
/// ImageNet's mean and spread, by channel, that SAM 2 normalises with.
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

/// SAM 2.1 Large, loaded. Running a session needs it to itself.
pub struct Sam2 {
    encoder: Mutex<Session>,
    decoder: Mutex<Session>,
    /// Whether it runs on the graphics card, rather than the processor.
    pub on_gpu: bool,
}

/// What the encoder makes of an image: its features at three scales.
pub struct Features([DynValue; 3]);

const FEATURES: [&str; 3] = ["image_embeddings.0", "image_embeddings.1", "image_embeddings.2"];

fn session(path: &Path, gpu: bool) -> ort::Result<Session> {
    let mut builder = Session::builder()?;
    if gpu {
        // DirectML runs a model's steps one at a time, and cannot have its
        // memory planned ahead.
        builder = builder
            .with_memory_pattern(false)?
            .with_parallel_execution(false)?
            .with_execution_providers([ep::DirectML::default().build().error_on_failure()])?;
    }
    builder.commit_from_file(path)
}

/// Loads the model from `folder`, once: loading takes a second or two. On the
/// graphics card if DirectML will have it, else on the processor.
pub fn load(folder: &Path) -> Result<Arc<Sam2>, String> {
    static LOADED: Mutex<Option<(PathBuf, Arc<Sam2>)>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, sam2)) = loaded.as_ref() {
        if at == folder {
            return Ok(sam2.clone());
        }
    }
    if !SAM21_LARGE.is_ready(folder) {
        return Err("SAM 2.1 Large has not been downloaded yet.".into());
    }
    let (encoder, decoder) = (folder.join("vision_encoder.onnx"), folder.join("prompt_encoder_mask_decoder.onnx"));
    let open = |gpu: bool| -> ort::Result<(Session, Session)> { Ok((session(&encoder, gpu)?, session(&decoder, gpu)?)) };
    let (sessions, on_gpu) = match open(true) {
        Ok(sessions) => (sessions, true),
        Err(error) => {
            log::warn!("SAM 2.1 Large is on the processor: DirectML could not be used ({error})");
            (open(false).map_err(|e| format!("Could not load SAM 2.1 Large: {e}"))?, false)
        }
    };
    let sam2 = Arc::new(Sam2 { encoder: Mutex::new(sessions.0), decoder: Mutex::new(sessions.1), on_gpu });
    *loaded = Some((folder.to_path_buf(), sam2.clone()));
    Ok(sam2)
}

/// The encoder's input for `image`, as SAM 2's own transforms make it: the
/// pixels as 0 to 1, squeezed to the input's square by bilinear filtering -
/// antialiased, in floating point, as PyTorch's - then normalised; channels
/// first.
fn input(image: &RgbImage) -> Vec<f32> {
    let float: Rgb32FImage = image.convert();
    let side = INPUT_SIZE as u32;
    let square = image::imageops::resize(&float, side, side, FilterType::Triangle);
    let plane = INPUT_SIZE * INPUT_SIZE;
    let mut pixels = vec![0.0; 3 * plane];
    for (i, pixel) in square.pixels().enumerate() {
        for c in 0..3 {
            pixels[c * plane + i] = (pixel.0[c] - MEAN[c]) / STD[c];
        }
    }
    pixels
}

/// What the encoder makes of `image`, the card's image at its own size.
pub fn embed(sam2: &Sam2, image: &RgbImage) -> Result<Features, String> {
    let failed = |e: ort::Error| format!("SAM 2.1 Large could not read the image: {e}");
    let pixels = Tensor::from_array(([1usize, 3, INPUT_SIZE, INPUT_SIZE], input(image))).map_err(failed)?;
    let mut encoder = sam2.encoder.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut outputs = encoder.run(ort::inputs!["pixel_values" => pixels]).map_err(failed)?;
    let mut take = |name: &str| outputs.remove(name).ok_or_else(|| format!("SAM 2.1 Large gave no {name}."));
    Ok(Features([take(FEATURES[0])?, take(FEATURES[1])?, take(FEATURES[2])?]))
}

/// The masks a click at `point` - a fraction of the image's width and
/// height - could mean, smallest first, leaving out empty ones and repeats.
pub fn candidates(sam2: &Sam2, features: &Features, working: &Working, point: [f32; 2]) -> Result<Vec<Candidate>, String> {
    let failed = |e: ort::Error| format!("SAM 2.1 Large failed: {e}");
    let side = INPUT_SIZE as f32;
    let points = Tensor::from_array(([1usize, 1, 1, 2], vec![point[0] * side, point[1] * side])).map_err(failed)?;
    let labels = Tensor::from_array(([1usize, 1, 1], vec![1i64])).map_err(failed)?;
    let boxes = Tensor::from_array(([1usize, 0, 4], Vec::<f32>::new())).map_err(failed)?;
    let mut decoder = sam2.decoder.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let outputs = decoder
        .run(ort::inputs![
            "input_points" => points,
            "input_labels" => labels,
            "input_boxes" => boxes,
            FEATURES[0] => &features.0[0],
            FEATURES[1] => &features.0[1],
            FEATURES[2] => &features.0[2],
        ])
        .map_err(failed)?;
    let (shape, masks) = outputs["pred_masks"].try_extract_tensor::<f32>().map_err(failed)?;
    let (_, scores) = outputs["iou_scores"].try_extract_tensor::<f32>().map_err(failed)?;
    let cells = LOW_RES * LOW_RES;
    let square = shape.len() == 5 && shape[3] == LOW_RES as i64 && shape[4] == LOW_RES as i64;
    if !square || masks.len() != scores.len() * cells || scores.is_empty() {
        return Err(format!("SAM 2.1 Large gave masks of the wrong size: {shape:?}"));
    }
    // The masks cover the whole image, squeezed square.
    let (width, height) = working.size();
    let across = [LOW_RES as f32 / width as f32, LOW_RES as f32 / height as f32];
    Ok(offered(scores.iter().zip(masks.chunks_exact(cells)).map(|(&score, mask)| (score, mask.to_vec())), across))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn normalises_the_image_squeezed_square_channels_first() {
        // A wide image, red on the left half and blue on the right.
        let image = RgbImage::from_fn(2048, 512, |x, _| if x < 1024 { Rgb([255, 0, 0]) } else { Rgb([0, 0, 255]) });
        let pixels = input(&image);
        let plane = INPUT_SIZE * INPUT_SIZE;
        assert_eq!(pixels.len(), 3 * plane);
        let at = |c: usize, x: usize, y: usize| pixels[c * plane + y * INPUT_SIZE + x];
        let near = |v: f32, want: f32| (v - want).abs() < 1e-4;
        // Red, left; blue, right; squeezed across, stretched down.
        assert!(near(at(0, 10, 1000), (1.0 - MEAN[0]) / STD[0]));
        assert!(near(at(2, 10, 1000), -MEAN[2] / STD[2]));
        assert!(near(at(0, 1000, 10), -MEAN[0] / STD[0]));
        assert!(near(at(2, 1000, 10), (1.0 - MEAN[2]) / STD[2]));
    }

    /// Checks the encoder's input against SAM 2's own transforms of a card,
    /// saved by PyTorch as a .npy of 1 x 3 x 1024 x 1024 floats. Use a PNG:
    /// JPEG decoders differ by a level or two, which shows here as up to
    /// about 0.01. A PNG matches to a few millionths.
    ///
    /// ```text
    /// PROXKIT_SAM2_CARD   a card image, a PNG
    /// PROXKIT_SAM2_INPUT  the .npy SAM 2's transforms made of it
    ///
    /// cargo test --lib check_sam2_input -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn check_sam2_input() {
        let (Ok(card), Ok(reference)) = (std::env::var("PROXKIT_SAM2_CARD"), std::env::var("PROXKIT_SAM2_INPUT")) else {
            println!("Set PROXKIT_SAM2_CARD and PROXKIT_SAM2_INPUT.");
            return;
        };
        let bytes = std::fs::read(reference).unwrap();
        let header = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        let theirs: Vec<f32> = bytes[10 + header..].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let ours = input(&crate::utils::image_file::open_image(&card).unwrap());
        assert_eq!(ours.len(), theirs.len());
        let most = ours.iter().zip(&theirs).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
        let mean = ours.iter().zip(&theirs).map(|(a, b)| (a - b).abs()).sum::<f32>() / ours.len() as f32;
        println!("ours vs SAM 2's transforms: differ by at most {most:.6}, {mean:.8} on average");
        assert!(most < 1e-3);
    }
}
