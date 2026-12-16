//! Finding the text on a card with PaddleOCR's PP-OCRv5 detection model.
//!
//! The model gives every pixel a likelihood of being text. As in PaddleOCR's
//! own DB post-processing, pixels above a threshold that touch make up a
//! region; a region is kept if the model is sure enough of it on average, and
//! grown back out by the margin the model was trained to leave round text.

use std::sync::OnceLock;

use image::imageops::FilterType;
use image::RgbImage;
use rten::Model;
use rten_tensor::prelude::*;
use rten_tensor::{NdTensor, Tensor};

use super::mask::{components, Bitmap};
use super::settings::Settings;

/// PaddleOCR's PP-OCRv5 mobile text detection model, built into the app so it
/// works offline and needs nothing installed. See models/README.md.
static DETECTION_MODEL: &[u8] = include_bytes!("../../models/ppocrv5_mobile_det.onnx");

/// The four corners of a region's box, in image pixels, going round it.
pub type Corners = [[f32; 2]; 4];

/// The ImageNet normalisation the model was trained with, applied - as
/// PaddleOCR does - to the image's channels in blue, green, red order.
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const DEVIATION: [f32; 3] = [0.229, 0.224, 0.225];

/// Loaded once: loading parses the whole model.
fn model() -> Result<&'static Model, String> {
    static MODEL: OnceLock<Model> = OnceLock::new();
    if let Some(model) = MODEL.get() {
        return Ok(model);
    }
    let model = Model::load_static_slice(DETECTION_MODEL)
        .map_err(|e| format!("Could not load the text detection model: {e}"))?;
    // Two first calls at once both load one; either is fine to keep.
    Ok(MODEL.get_or_init(|| model))
}

/// The size the image is given to the model at: its longer side
/// `settings.detection_size`, both sides a multiple of 32 as the model needs.
fn model_size(width: u32, height: u32, settings: &Settings) -> (u32, u32) {
    let scale = settings.detection_size / width.max(height) as f32;
    let fit = |v: u32| (((v as f32 * scale) / 32.0).round().max(1.0) * 32.0) as u32;
    (fit(width), fit(height))
}

/// How likely each pixel of the image, at the model's size, is to be text.
fn text_likelihood(image: &RgbImage, settings: &Settings) -> Result<NdTensor<f32, 2>, String> {
    let (width, height) = model_size(image.width(), image.height(), settings);
    let resized = image::imageops::resize(image, width, height, FilterType::Triangle);
    let mut input = NdTensor::<f32, 4>::zeros([1, 3, height as usize, width as usize]);
    for (x, y, pixel) in resized.enumerate_pixels() {
        let [r, g, b] = pixel.0;
        for (channel, value) in [b, g, r].into_iter().enumerate() {
            input[[0, channel, y as usize, x as usize]] = (value as f32 / 255.0 - MEAN[channel]) / DEVIATION[channel];
        }
    }
    let output: Tensor<f32> = model()?
        .run_one(input.view().as_dyn().into(), None)
        .map_err(|e| format!("Text detection failed: {e}"))?
        .try_into()
        .map_err(|e| format!("Text detection gave an unexpected result: {e:?}"))?;
    let shape = output.shape().to_vec();
    if shape.len() != 4 || shape[2] != height as usize || shape[3] != width as usize {
        return Err(format!("Text detection gave a result of the wrong shape: {shape:?}"));
    }
    Ok(NdTensor::from_data([height as usize, width as usize], output.to_vec()))
}

/// The text regions in a likelihood map, as level boxes in the map's pixels.
///
/// PaddleOCR's DB post-processing, with level boxes: text on a card runs
/// level. A region is the pixels above `settings.text_threshold` that touch;
/// it is kept if their average likelihood is at least `settings.box_score`,
/// and its box is then grown by area x `settings.unclip` / perimeter, the
/// margin the model was trained to shrink text regions by.
pub fn regions(likelihood: &NdTensor<f32, 2>, settings: &Settings) -> Vec<[f32; 4]> {
    let [rows, columns] = likelihood.shape();
    let mut text = Bitmap::new(columns, rows);
    for y in 0..rows {
        for x in 0..columns {
            if likelihood[[y, x]] > settings.text_threshold {
                text.set(x, y, true);
            }
        }
    }
    components(&text, true)
        .into_iter()
        .filter_map(|patch| {
            let score = patch.pixels.iter().map(|&(x, y)| likelihood[[y, x]]).sum::<f32>() / patch.pixels.len() as f32;
            let xs = patch.pixels.iter().map(|p| p.0 as f32);
            let ys = patch.pixels.iter().map(|p| p.1 as f32);
            let (left, right) = (xs.clone().fold(f32::MAX, f32::min), xs.fold(f32::MIN, f32::max) + 1.0);
            let (top, bottom) = (ys.clone().fold(f32::MAX, f32::min), ys.fold(f32::MIN, f32::max) + 1.0);
            let (width, height) = (right - left, bottom - top);
            // PaddleOCR drops regions under three pixels across.
            if score < settings.box_score || width.min(height) < 3.0 {
                return None;
            }
            let grow = width * height * settings.unclip / (2.0 * (width + height));
            Some([left - grow, top - grow, right + grow, bottom + grow])
        })
        .collect()
}

/// Puts regions in reading order - top to bottom, then left to right along
/// each line - and numbers the lines. A region is on the line before it if
/// their middles are level to within half its height.
pub fn reading_order(mut boxes: Vec<[f32; 4]>) -> Vec<(usize, [f32; 4])> {
    let middle = |b: &[f32; 4]| (b[1] + b[3]) / 2.0;
    boxes.sort_by(|a, b| middle(a).total_cmp(&middle(b)));
    let mut lines: Vec<Vec<[f32; 4]>> = Vec::new();
    for region in boxes {
        let height = region[3] - region[1];
        match lines.last_mut() {
            Some(line) if (middle(&region) - middle(line.last().unwrap())).abs() <= 0.5 * height => line.push(region),
            _ => lines.push(vec![region]),
        }
    }
    lines
        .into_iter()
        .enumerate()
        .flat_map(|(number, mut line)| {
            line.sort_by(|a, b| a[0].total_cmp(&b[0]));
            line.into_iter().map(move |region| (number, region))
        })
        .collect()
}

/// The text on the image, as boxes in the image's pixels, each with the line
/// of text it is on, in reading order.
pub fn find_regions(image: &RgbImage, settings: &Settings) -> Result<Vec<(usize, Corners)>, String> {
    let likelihood = text_likelihood(image, settings)?;
    let [rows, columns] = likelihood.shape();
    let (sx, sy) = (image.width() as f32 / columns as f32, image.height() as f32 / rows as f32);
    let (width, height) = (image.width() as f32, image.height() as f32);
    Ok(reading_order(regions(&likelihood, settings))
        .into_iter()
        .map(|(line, [left, top, right, bottom])| {
            let (left, right) = ((left * sx).max(0.0), (right * sx).min(width));
            let (top, bottom) = ((top * sy).max(0.0), (bottom * sy).min(height));
            (line, [[left, top], [right, top], [right, bottom], [left, bottom]])
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_size_keeps_the_shape_in_multiples_of_32() {
        let settings = Settings { detection_size: 1920.0, ..Settings::default() };
        assert_eq!(model_size(3288, 4488, &settings), (1408, 1920));
        assert_eq!(model_size(745, 1040, &settings), (1376, 1920));
    }

    #[test]
    fn regions_are_kept_by_how_sure_the_model_is_and_grown_back_out() {
        let mut likelihood = NdTensor::<f32, 2>::zeros([40, 100]);
        // A confident line of text, 60 x 10, and a doubtful smudge.
        for y in 10..20 {
            for x in 10..70 {
                likelihood[[y, x]] = 0.9;
            }
        }
        for y in 30..34 {
            for x in 80..90 {
                likelihood[[y, x]] = 0.4;
            }
        }
        let found = regions(&likelihood, &Settings::default());
        assert_eq!(found.len(), 1);
        // Grown by 60 x 10 x 1.5 / (2 x 70) = 6.43 each side.
        let [left, top, right, bottom] = found[0];
        let grow = 60.0 * 10.0 * 1.5 / 140.0;
        assert!((left - (10.0 - grow)).abs() < 1e-4 && (right - (70.0 + grow)).abs() < 1e-4);
        assert!((top - (10.0 - grow)).abs() < 1e-4 && (bottom - (20.0 + grow)).abs() < 1e-4);
    }

    #[test]
    fn reading_order_goes_down_the_lines_and_along_each() {
        let ordered = reading_order(vec![
            [60.0, 100.0, 90.0, 120.0],
            [10.0, 102.0, 50.0, 121.0],
            [10.0, 10.0, 200.0, 30.0],
        ]);
        let lines: Vec<usize> = ordered.iter().map(|(line, _)| *line).collect();
        let lefts: Vec<f32> = ordered.iter().map(|(_, b)| b[0]).collect();
        assert_eq!(lines, vec![0, 1, 1]);
        assert_eq!(lefts, vec![10.0, 10.0, 60.0]);
    }
}
