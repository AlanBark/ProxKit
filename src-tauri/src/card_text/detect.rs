//! Finding the words on a card with the ocrs text detection model.

use std::sync::OnceLock;

use image::RgbImage;
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use rten::Model;
use rten_imageproc::{RectF, RotatedRect};
use rten_tensor::prelude::*;

use super::mask::{components, Bitmap};
use super::settings::Settings;

/// The ocrs text detection model, built into the app so it works offline and
/// needs nothing installed. See models/README.md for where it comes from.
static DETECTION_MODEL: &[u8] = include_bytes!("../../models/text-detection.onnx");

/// The four corners of a word's box, in image pixels, going round it.
pub type Corners = [[f32; 2]; 4];

/// How far each word's box is grown past its text pixels, as ocrs does.
const EXPAND: f32 = 3.0;

/// Loaded once: building the engine parses the whole model.
fn engine() -> Result<&'static OcrEngine, String> {
    static ENGINE: OnceLock<OcrEngine> = OnceLock::new();
    if let Some(engine) = ENGINE.get() {
        return Ok(engine);
    }
    let model = Model::load_static_slice(DETECTION_MODEL)
        .map_err(|e| format!("Could not load the text detection model: {e}"))?;
    let engine = OcrEngine::new(OcrEngineParams {
        detection_model: Some(model),
        ..Default::default()
    })
    .map_err(|e| format!("Could not start text detection: {e}"))?;
    // Two first calls at once both build one; either is fine to keep.
    Ok(ENGINE.get_or_init(|| engine))
}

/// The words on the image, as level boxes grouped into lines of text in
/// reading order.
///
/// The model gives each pixel a likelihood of being text. Pixels above
/// `settings.text_threshold` that touch make up a word, as in ocrs's own
/// `detect_words` - done here rather than there so the threshold, which ocrs
/// fixes, can be tuned, and the boxes kept level.
pub fn find_words(image: &RgbImage, settings: &Settings) -> Result<Vec<Vec<Corners>>, String> {
    let engine = engine()?;
    let source = ImageSource::from_bytes(image.as_raw(), image.dimensions())
        .map_err(|e| format!("Could not read the image for text detection: {e}"))?;
    let input = engine
        .prepare_input(source)
        .map_err(|e| format!("Could not prepare the image for text detection: {e}"))?;
    let likelihood = engine
        .detect_text_pixels(&input)
        .map_err(|e| format!("Text detection failed: {e}"))?;

    let [rows, columns] = likelihood.shape();
    let mut text = Bitmap::new(columns, rows);
    for y in 0..rows {
        for x in 0..columns {
            if likelihood[[y, x]] > settings.text_threshold {
                text.set(x, y, true);
            }
        }
    }

    let words: Vec<RotatedRect> = components(&text, true)
        .into_iter()
        .filter_map(|patch| {
            let xs = patch.pixels.iter().map(|p| p.0 as f32);
            let ys = patch.pixels.iter().map(|p| p.1 as f32);
            let left = xs.clone().fold(f32::MAX, f32::min) - EXPAND;
            let right = xs.fold(f32::MIN, f32::max) + 1.0 + EXPAND;
            let top = ys.clone().fold(f32::MAX, f32::min) - EXPAND;
            let bottom = ys.fold(f32::MIN, f32::max) + 1.0 + EXPAND;
            let area = (right - left) * (bottom - top);
            (area >= settings.min_word_area).then(|| RotatedRect::from_rect(RectF::from_tlbr(top, left, bottom, right)))
        })
        .collect();

    let lines = engine.find_text_lines(&input, &words);
    Ok(lines
        .iter()
        .map(|line| line.iter().map(|word| level_corners(word)).collect())
        .collect())
}

/// A box's corners from the top left, going round clockwise.
fn level_corners(word: &RotatedRect) -> Corners {
    let corners = word.corners();
    let xs = corners.map(|c| c.x);
    let ys = corners.map(|c| c.y);
    let left = xs.iter().copied().fold(f32::MAX, f32::min);
    let right = xs.iter().copied().fold(f32::MIN, f32::max);
    let top = ys.iter().copied().fold(f32::MAX, f32::min);
    let bottom = ys.iter().copied().fold(f32::MIN, f32::max);
    [[left, top], [right, top], [right, bottom], [left, bottom]]
}
