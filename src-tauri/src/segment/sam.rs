//! Segment Anything's two halves, as MobileSAM has them: the image encoder
//! reads the image once, and the mask decoder turns clicks and boxes into
//! masks against what it read, quickly enough to run on every click.
//!
//! The decoder is the one in Segment Anything's own ONNX export: it takes
//! points in the encoder's input frame, labelled 1 for a point on the object,
//! 0 for one off it, and 2 and 3 for a box's corners; and gives back four
//! masks with how good it expects each is. The first is its single best guess
//! for prompts that pin the object down; the other three are a small, a middle
//! and a large reading of a single click, which on its own is ambiguous - the
//! window, the tower, or the whole castle.

use image::imageops::FilterType;
use image::RgbImage;
use rten_tensor::prelude::*;
use rten_tensor::{NdTensor, Tensor};

use super::model::Sam;

/// The longest side of the image the encoder reads, in pixels.
pub const INPUT_SIZE: u32 = 1024;

/// The card image at the encoder's size - the size masks are worked at.
pub struct Working {
    /// The original image's size.
    pub width: u32,
    pub height: u32,
    /// Working pixels to the original image's pixel.
    pub scale: f32,
    pub image: RgbImage,
}

impl Working {
    pub fn new(image: &RgbImage) -> Working {
        let (width, height) = image.dimensions();
        let scale = INPUT_SIZE as f32 / width.max(height).max(1) as f32;
        let fit = |side: u32| ((side as f32 * scale).round() as u32).clamp(1, INPUT_SIZE);
        Working {
            width,
            height,
            scale,
            image: image::imageops::resize(image, fit(width), fit(height), FilterType::Triangle),
        }
    }

    pub fn size(&self) -> (usize, usize) {
        (self.image.width() as usize, self.image.height() as usize)
    }
}

/// What the encoder makes of the image, for the decoder to work against.
pub fn embed(sam: &Sam, working: &Working) -> Result<Tensor<f32>, String> {
    let (width, height) = working.size();
    // Raw pixels, rows of RGB: the export normalises and pads them itself.
    let pixels = NdTensor::<f32, 3>::from_fn([height, width, 3], |[y, x, c]| {
        working.image.get_pixel(x as u32, y as u32).0[c] as f32
    });
    let input = *sam.encoder.input_ids().first().ok_or("Object select's model has no input.")?;
    let output = *sam.encoder.output_ids().first().ok_or("Object select's model has no output.")?;
    let [embedding] = sam
        .encoder
        .run_n(vec![(input, pixels.view().into())], [output], None)
        .map_err(|e| format!("Object select could not read the image: {e}"))?;
    embedding.try_into().map_err(|e| format!("Object select read the image wrongly: {e:?}"))
}

/// What to find, in working pixels: points on (true) or off (false) the
/// object, and a box round it.
#[derive(Clone, Debug, Default)]
pub struct Prompt {
    pub points: Vec<([f32; 2], bool)>,
    pub rect: Option<[[f32; 2]; 2]>,
}

impl Prompt {
    /// A single click, which could mean the part or the whole.
    fn is_ambiguous(&self) -> bool {
        self.rect.is_none() && self.points.len() == 1 && self.points[0].1
    }
}

/// The side of the decoder's masks, which cover its 1024-pixel input.
pub const LOW_RES: usize = 256;

/// A mask the decoder offers: how good it expects it to be, and its logits -
/// above 0 is in the mask - at the decoder's own 256 by 256.
pub struct Candidate {
    pub score: f32,
    low: Vec<f32>,
    area: usize,
    /// The mask's cells to a working pixel, across and down.
    cells: [f32; 2],
}

impl Candidate {
    /// The mask's logits over the working image, scaled up as the models' own
    /// code does: bilinear (PyTorch's, corners not aligned), the mask's top
    /// left on the image's. MobileSAM's masks cover its square input, the
    /// image in its top-left; SAM 2's are the image's, squeezed square.
    pub fn field(&self, working: &Working) -> Vec<f32> {
        let (width, height) = working.size();
        let source = |i: usize, scale: f32| {
            let s = ((i as f32 + 0.5) * scale - 0.5).max(0.0);
            let lo = (s.floor() as usize).min(LOW_RES - 1);
            (lo, (lo + 1).min(LOW_RES - 1), s - lo as f32)
        };
        let columns: Vec<(usize, usize, f32)> = (0..width).map(|x| source(x, self.cells[0])).collect();
        let mut field = Vec::with_capacity(width * height);
        for y in 0..height {
            let (y0, y1, fy) = source(y, self.cells[1]);
            let (top, bottom) = (&self.low[y0 * LOW_RES..][..LOW_RES], &self.low[y1 * LOW_RES..][..LOW_RES]);
            for &(x0, x1, fx) in &columns {
                let upper = top[x0] + (top[x1] - top[x0]) * fx;
                let lower = bottom[x0] + (bottom[x1] - bottom[x0]) * fx;
                field.push(upper + (lower - upper) * fy);
            }
        }
        field
    }
}

/// The masks a decoder offered, with their scores, as candidates, smallest
/// first, leaving out empty ones and repeats. `cells` are a mask's cells to
/// a working pixel, across and down.
pub fn offered(masks: impl IntoIterator<Item = (f32, Vec<f32>)>, cells: [f32; 2]) -> Vec<Candidate> {
    let mut found: Vec<Candidate> = masks
        .into_iter()
        .map(|(score, low)| {
            let area = low.iter().filter(|&&v| v > 0.0).count();
            Candidate { score, low, area, cells }
        })
        .filter(|candidate| candidate.area > 0)
        .collect();
    // The better of two near-identical masks stays.
    found.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Candidate> = Vec::new();
    for candidate in found {
        if kept.iter().all(|k| overlap(&k.low, &candidate.low) < SAME_MASK) {
            kept.push(candidate);
        }
    }
    kept.sort_by_key(|candidate| candidate.area);
    kept
}

/// Points in the decoder's input: the prompt's, a box as its two corners,
/// and with no box, a padding point, as the export expects.
fn decoder_points(prompt: &Prompt) -> (Vec<f32>, Vec<f32>) {
    let mut coords = Vec::new();
    let mut labels = Vec::new();
    for &([x, y], on) in &prompt.points {
        coords.extend([x, y]);
        labels.push(if on { 1.0 } else { 0.0 });
    }
    match prompt.rect {
        Some([a, b]) => {
            coords.extend([a[0].min(b[0]), a[1].min(b[1]), a[0].max(b[0]), a[1].max(b[1])]);
            labels.extend([2.0, 3.0]);
        }
        None => {
            coords.extend([0.0, 0.0]);
            labels.push(-1.0);
        }
    }
    (coords, labels)
}

fn overlap(a: &[f32], b: &[f32]) -> f32 {
    let (mut both, mut either) = (0usize, 0usize);
    for (&p, &q) in a.iter().zip(b) {
        both += (p > 0.0 && q > 0.0) as usize;
        either += (p > 0.0 || q > 0.0) as usize;
    }
    if either == 0 { 1.0 } else { both as f32 / either as f32 }
}

/// Masks this close to one already offered are the same mask.
const SAME_MASK: f32 = 0.95;

/// MobileSAM's masks for a prompt, smallest first, leaving out empty ones
/// and repeats. For a single click, the small, middle and large readings of
/// it; otherwise the decoder's one best guess.
pub fn candidates(sam: &Sam, embedding: &Tensor<f32>, working: &Working, prompt: &Prompt) -> Result<Vec<Candidate>, String> {
    let (width, height) = working.size();
    let (coords, labels) = decoder_points(prompt);
    let count = labels.len();
    let point_coords = NdTensor::from_data([1, count, 2], coords);
    let point_labels = NdTensor::from_data([1, count], labels);
    let mask_input = NdTensor::<f32, 4>::zeros([1, 1, LOW_RES, LOW_RES]);
    let has_mask_input = NdTensor::from_data([1], vec![0.0f32]);
    let size = NdTensor::from_data([2], vec![height as f32, width as f32]);

    let decoder = &sam.decoder;
    let node = |name: &str| decoder.find_node(name).ok_or_else(|| format!("Object select's model has no {name}."));
    // The masks at their own size: scaling them up is left until one is used.
    let [masks, scores] = decoder
        .run_n(
            vec![
                (node("image_embeddings")?, embedding.view().into()),
                (node("point_coords")?, point_coords.view().into()),
                (node("point_labels")?, point_labels.view().into()),
                (node("mask_input")?, mask_input.view().into()),
                (node("has_mask_input")?, has_mask_input.view().into()),
                (node("orig_im_size")?, size.view().into()),
            ],
            [node("low_res_masks")?, node("iou_predictions")?],
            None,
        )
        .map_err(|e| format!("Object select failed: {e}"))?;
    let masks: NdTensor<f32, 4> = masks.try_into().map_err(|e| format!("Object select gave no masks: {e:?}"))?;
    let scores: Tensor<f32> = scores.try_into().map_err(|e| format!("Object select gave no scores: {e:?}"))?;
    let scores = scores.to_vec();
    let [_, offered, mask_height, mask_width] = masks.shape();
    if mask_height != LOW_RES || mask_width != LOW_RES || scores.len() != offered || offered == 0 {
        return Err(format!("Object select gave masks of the wrong size: {:?}", masks.shape()));
    }

    let which: Vec<usize> = if prompt.is_ambiguous() && offered > 1 { (1..offered).collect() } else { vec![0] };
    // Its masks cover the 1024-pixel square the working image sits in.
    let cells = LOW_RES as f32 / INPUT_SIZE as f32;
    Ok(self::offered(which.into_iter().map(|m| (scores[m], masks.slice((0, m)).to_vec())), [cells, cells]))
}

/// The decoder's own masks, scaled up by the model, for checking `Candidate::field`.
#[cfg(test)]
pub fn model_masks(sam: &Sam, embedding: &Tensor<f32>, working: &Working, prompt: &Prompt) -> Vec<Vec<f32>> {
    let (width, height) = working.size();
    let (coords, labels) = decoder_points(prompt);
    let count = labels.len();
    let decoder = &sam.decoder;
    let node = |name: &str| decoder.find_node(name).unwrap();
    let point_coords = NdTensor::from_data([1, count, 2], coords);
    let point_labels = NdTensor::from_data([1, count], labels);
    let mask_input = NdTensor::<f32, 4>::zeros([1, 1, LOW_RES, LOW_RES]);
    let has_mask_input = NdTensor::from_data([1], vec![0.0f32]);
    let size = NdTensor::from_data([2], vec![height as f32, width as f32]);
    let [masks] = decoder
        .run_n(
            vec![
                (node("image_embeddings"), embedding.view().into()),
                (node("point_coords"), point_coords.view().into()),
                (node("point_labels"), point_labels.view().into()),
                (node("mask_input"), mask_input.view().into()),
                (node("has_mask_input"), has_mask_input.view().into()),
                (node("orig_im_size"), size.view().into()),
            ],
            [node("masks")],
            None,
        )
        .unwrap();
    let masks: NdTensor<f32, 4> = masks.try_into().unwrap();
    (0..masks.shape()[1]).map(|m| masks.slice((0, m)).to_vec()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn works_at_the_encoders_size_keeping_the_shape() {
        let working = Working::new(&RgbImage::new(3264, 4440));
        assert_eq!(working.size(), (753, 1024));
        assert!((working.scale - 1024.0 / 4440.0).abs() < 1e-6);
        let small = Working::new(&RgbImage::new(500, 300));
        assert_eq!(small.size(), (1024, 614));
    }

    #[test]
    fn pads_points_without_a_box_and_labels_a_boxs_corners() {
        let click = Prompt { points: vec![([10.0, 20.0], true), ([30.0, 40.0], false)], rect: None };
        assert_eq!(decoder_points(&click), (vec![10.0, 20.0, 30.0, 40.0, 0.0, 0.0], vec![1.0, 0.0, -1.0]));
        let boxed = Prompt { points: vec![], rect: Some([[50.0, 5.0], [10.0, 25.0]]) };
        assert_eq!(decoder_points(&boxed), (vec![10.0, 5.0, 50.0, 25.0], vec![2.0, 3.0]));
    }

    #[test]
    fn scales_masks_up_as_pytorch_does() {
        // Logits rising one a cell to the right: scaled up four times, each
        // pixel's value is where its middle falls in the cells', clamped at
        // the edge as PyTorch clamps it.
        let low: Vec<f32> = (0..LOW_RES * LOW_RES).map(|i| (i % LOW_RES) as f32).collect();
        let candidate = Candidate { score: 1.0, low, area: 1, cells: [0.25, 0.25] };
        let working = Working::new(&RgbImage::new(1024, 1024));
        let field = candidate.field(&working);
        assert_eq!(field.len(), 1024 * 1024);
        assert_eq!(&field[..6], &[0.0, 0.0, 0.125, 0.375, 0.625, 0.875]);
        assert_eq!(field[1023], 255.0);
        // Cropped to the image, which sits in the input's top-left.
        let narrow = Working::new(&RgbImage::new(512, 1024));
        assert_eq!(candidate.field(&narrow).len(), 512 * 1024);
        assert_eq!(candidate.field(&narrow)[511], field[511]);
    }

    #[test]
    fn scales_masks_covering_the_image_to_its_shape() {
        // SAM 2's masks are the image squeezed square: a half-width image
        // takes the mask's columns twice as fast as its rows.
        let low: Vec<f32> = (0..LOW_RES * LOW_RES).map(|i| (i % LOW_RES) as f32 + (i / LOW_RES) as f32 * 1000.0).collect();
        let narrow = Working::new(&RgbImage::new(512, 1024));
        let candidate = Candidate { score: 1.0, low, area: 1, cells: [0.5, 0.25] };
        let field = candidate.field(&narrow);
        assert_eq!(field.len(), 512 * 1024);
        // Across, the last column; down, the last row.
        assert_eq!(field[511], 255.0);
        assert_eq!(field[1023 * 512], 255_000.0);
        // Two pixels to a cell across: the middle of pixel 2 is cell 0.75.
        assert_eq!(field[2], 0.75);
    }

    #[test]
    fn offers_masks_smallest_first_without_empty_ones_or_repeats() {
        let mask = |cells: usize| -> Vec<f32> { (0..LOW_RES * LOW_RES).map(|i| if i < cells { 1.0 } else { -1.0 }).collect() };
        let offered = offered(
            [(0.5, mask(1000)), (0.9, mask(990)), (0.7, mask(0)), (0.6, mask(200))],
            [0.25, 0.25],
        );
        // The empty mask goes, and of the two near the same, the better rated.
        let kept: Vec<(f32, usize)> = offered.iter().map(|c| (c.score, c.area)).collect();
        assert_eq!(kept, vec![(0.6, 200), (0.9, 990)]);
    }

    #[test]
    fn only_a_single_click_on_the_object_is_ambiguous() {
        assert!(Prompt { points: vec![([1.0, 1.0], true)], rect: None }.is_ambiguous());
        assert!(!Prompt { points: vec![([1.0, 1.0], true), ([2.0, 2.0], true)], rect: None }.is_ambiguous());
        assert!(!Prompt { points: vec![([1.0, 1.0], true)], rect: Some([[0.0, 0.0], [5.0, 5.0]]) }.is_ambiguous());
    }
}
