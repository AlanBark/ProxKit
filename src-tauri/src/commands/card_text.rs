//! Card Art's text tracing: find the words on a card image, then trace the
//! centre lines of the letters in the words the user kept.
//!
//! Everything crossing to the frontend is in the image's own pixels, with the
//! image's size alongside; the frontend places them on the card, as only it
//! knows the bleed.

use std::path::Path;

use image::RgbImage;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::card_text::{self, Corners, Settings, Stroke};

/// A point in the card image, in pixels from its top-left corner.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct ImagePoint {
    pub x: f32,
    pub y: f32,
}

/// A word found on the card.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct FoundWord {
    /// The four corners of the box round the word, going round it.
    pub corners: Vec<ImagePoint>,
    /// Which line of text it is on, counting in reading order from 0.
    pub line: u32,
}

/// Every word found on the card.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct FoundText {
    /// The image's size in pixels.
    pub width: u32,
    pub height: u32,
    /// In reading order.
    pub words: Vec<FoundWord>,
}

/// A point on a traced stroke.
#[derive(Debug, Clone, Copy, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct TracedPoint {
    pub x: f32,
    pub y: f32,
    /// Whether the stroke curves through it rather than turning a corner.
    pub smooth: bool,
}

/// One pen stroke down the middle of a letter, or part of one.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct TracedStroke {
    pub points: Vec<TracedPoint>,
    /// Whether the last point joins back to the first, as round an O.
    pub closed: bool,
}

/// The strokes traced through each word asked for.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct TracedText {
    /// The image's size in pixels.
    pub width: u32,
    pub height: u32,
    /// One list per word, in the order they were asked for.
    pub words: Vec<Vec<TracedStroke>>,
}

fn open_image(path: &str) -> Result<RgbImage, String> {
    let name = Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());
    let image = image::ImageReader::open(path)
        .map_err(|e| format!("Could not open {name}: {e}"))?
        // The extension is not always what the file is.
        .with_guessed_format()
        .map_err(|e| format!("Could not read {name}: {e}"))?
        .decode()
        .map_err(|e| format!("Could not read {name} as an image: {e}"))?;
    Ok(image.into_rgb8())
}

fn to_corners(points: &[ImagePoint]) -> Result<Corners, String> {
    match points {
        [a, b, c, d] => Ok([[a.x, a.y], [b.x, b.y], [c.x, c.y], [d.x, d.y]]),
        _ => Err(format!("A word's box needs 4 corners, not {}.", points.len())),
    }
}

fn to_traced(stroke: Stroke) -> TracedStroke {
    TracedStroke {
        points: stroke
            .points
            .into_iter()
            .map(|p| TracedPoint { x: p.x, y: p.y, smooth: p.smooth })
            .collect(),
        closed: stroke.closed,
    }
}

/// Image work is slow next to an IPC call, so it runs off the async runtime.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Text tracing stopped unexpectedly: {e}"))?
}

/// Finds the words on the card image at `path`.
#[tauri::command]
pub async fn find_card_text(path: String) -> Result<FoundText, String> {
    off_thread(move || {
        let image = open_image(&path)?;
        let settings = Settings::default();
        let found = card_text::drop_untraceable(&image, card_text::find_text(&image, &settings)?, &settings);
        let words = found
            .lines
            .into_iter()
            .enumerate()
            .flat_map(|(line, words)| {
                words.into_iter().map(move |corners| FoundWord {
                    corners: corners.iter().map(|&[x, y]| ImagePoint { x, y }).collect(),
                    line: line as u32,
                })
            })
            .collect();
        Ok(FoundText { width: image.width(), height: image.height(), words })
    })
    .await
}

/// Traces the letters in each of `words` - boxes from `find_card_text` - in
/// the card image at `path`.
#[tauri::command]
pub async fn trace_card_text(path: String, words: Vec<Vec<ImagePoint>>) -> Result<TracedText, String> {
    off_thread(move || {
        let boxes = words.iter().map(|corners| to_corners(corners)).collect::<Result<Vec<_>, _>>()?;
        let image = open_image(&path)?;
        let traced = card_text::trace_words(&image, &boxes, &Settings::default())
            .into_iter()
            .map(|strokes| strokes.into_iter().map(to_traced).collect())
            .collect();
        Ok(TracedText { width: image.width(), height: image.height(), words: traced })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_box_must_have_four_corners() {
        let point = ImagePoint { x: 1.0, y: 2.0 };
        assert_eq!(to_corners(&[point; 4]).unwrap(), [[1.0, 2.0]; 4]);
        assert!(to_corners(&[point; 3]).is_err());
    }

    #[test]
    fn opening_a_missing_image_names_it() {
        let error = open_image("C:/nowhere/at/all/card.png").unwrap_err();
        assert!(error.contains("card.png"), "{error}");
    }
}
