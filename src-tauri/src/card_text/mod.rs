//! Card Art's text tracing: find the text on a card, then trace the centre
//! line of each letter in the regions the user keeps, as pen strokes.
//!
//! - Finding text: PaddleOCR's PP-OCRv5 detection model (`detect`).
//! - Cutting out letters: split from their background within each region (`mask`).
//! - Centre lines: the medial axis of each letter's outline, by the
//!   `centerline` crate (`centreline`).
//! - Pen paths: each centre line as the fewest straight lines and Bezier
//!   curves within a set distance of it, as a pen tool draws them (`fit`).
//!
//! Every number it can be tuned by is in `Settings`. The sample card check at
//! the end of this file runs the whole thing over a folder of cards and draws
//! what happened, which is how to tell what a setting needs to be.

mod centreline;
mod detect;
mod fit;
mod mask;
mod settings;

use image::RgbImage;
use rayon::prelude::*;

pub use centreline::Stroke;
pub use detect::Corners;
pub use settings::Settings;
// Smart select draws its selections' edges with the same fitting, and
// tidies them with the same bitmaps.
pub(crate) use fit::{fit_stroke, FitSettings, StrokePoint};
pub(crate) use mask::{components, Bitmap};

/// A region of text found on the card: which line of text it is on, counting
/// in reading order, and its box.
pub type Region = (usize, Corners);

/// The text on the card, in reading order, leaving out anything not worth
/// tracing.
pub fn find_text(image: &RgbImage, settings: &Settings) -> Result<Vec<Region>, String> {
    Ok(drop_untraceable(image, detect::find_regions(image, settings)?, settings))
}

/// The middle of the regions' heights: the card's usual size of text.
fn typical_height(regions: &[Corners]) -> f32 {
    let mut heights: Vec<f32> = regions.iter().map(|c| mask::WordBox::from_corners(c).text_height()).collect();
    if heights.is_empty() {
        return 0.0;
    }
    let middle = heights.len() / 2;
    *heights.select_nth_unstable_by(middle, f32::total_cmp).1
}

/// The pen strokes down the middle of the letters in one region, in card
/// image pixels. Empty if nothing in the box looks like letters.
/// `typical_height` is the card's usual text height; see `mask::word_mask`.
/// `pen_width` is the width of the pen's line in image pixels, for where to
/// stop the strokes' tips; see `centreline::trim_for_pen`. `deviation` is how
/// far, in image pixels, the paths may stray from the centre lines; see
/// `fit::fit_stroke`.
fn trace_region(
    image: &RgbImage,
    corners: &Corners,
    settings: &Settings,
    typical_height: f32,
    pen_width: f32,
    deviation: f32,
) -> Vec<Stroke> {
    let Some(letters) = mask::word_mask(image, corners, settings, typical_height, true) else {
        return Vec::new();
    };
    let pen_radius = 0.5 * pen_width * letters.scale;
    let mut strokes = centreline::strokes(&letters.ink, letters.stroke_width, settings, pen_radius, deviation * letters.scale);
    let to_image = |[x, y]: [f32; 2]| letters.to_image(x, y);
    for stroke in &mut strokes {
        for point in &mut stroke.points {
            [point.x, point.y] = letters.to_image(point.x, point.y);
            point.handle_in = point.handle_in.map(to_image);
            point.handle_out = point.handle_out.map(to_image);
        }
    }
    strokes
}

/// The strokes through the letters of each region, side by side, for a pen
/// whose line is `pen_width` image pixels wide, straying at most `deviation`
/// image pixels from the letters' centre lines.
pub fn trace_regions(image: &RgbImage, regions: &[Corners], settings: &Settings, pen_width: f32, deviation: f32) -> Vec<Vec<Stroke>> {
    let typical = typical_height(regions);
    regions.par_iter().map(|corners| trace_region(image, corners, settings, typical, pen_width, deviation)).collect()
}

/// Whether a region has enough letters in it to be worth tracing, rather
/// than being a patch of frame or artwork texture.
fn worth_tracing(image: &RgbImage, corners: &Corners, settings: &Settings, typical_height: f32) -> bool {
    let Some(letters) = mask::word_mask(image, corners, settings, typical_height, false) else {
        return false;
    };
    let shape = mask::WordBox::from_corners(corners);
    let area = 4.0 * shape.half_width * shape.half_height;
    letters.ink.ink().count() as f32 >= settings.min_coverage * area
}

/// Leaves out the regions not worth tracing, so they need not be deleted by hand.
fn drop_untraceable(image: &RgbImage, regions: Vec<Region>, settings: &Settings) -> Vec<Region> {
    let boxes: Vec<Corners> = regions.iter().map(|(_, corners)| *corners).collect();
    let typical = typical_height(&boxes);
    let worth: Vec<bool> = boxes.par_iter().map(|corners| worth_tracing(image, corners, settings, typical)).collect();
    regions.into_iter().zip(worth).filter(|(_, keep)| *keep).map(|(region, _)| region).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;
    use std::path::{Path, PathBuf};

    fn word(x: f32, y: f32, width: f32, height: f32) -> Corners {
        [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
    }

    #[test]
    fn leaves_out_boxes_with_hardly_any_ink_in_them() {
        // A letter, and a patch of background with one speck in it.
        let image = RgbImage::from_fn(200, 100, |x, y| {
            let letter = (40..46).contains(&x) && (20..50).contains(&y);
            let speck = (150..153).contains(&x) && (30..33).contains(&y);
            if letter || speck { Rgb([20, 20, 20]) } else { Rgb([230, 230, 230]) }
        });
        let letter = word(30.0, 15.0, 30.0, 40.0);
        let texture = word(120.0, 15.0, 70.0, 40.0);
        let kept = drop_untraceable(&image, vec![(0, letter), (0, texture), (1, texture)], &Settings::default());
        assert_eq!(kept, vec![(0, letter)]);
    }

    /// Checks text tracing on sample cards, drawing what happened to each.
    ///
    /// ```text
    /// PROXKIT_TEXT_SAMPLES   a card image, or a folder of them
    /// PROXKIT_TEXT_OUT       the folder to draw into
    /// PROXKIT_TEXT_SETTINGS  optional changes to `Settings`, e.g. margin=0.8,corner=30
    /// PROXKIT_PEN_MM         the pen's line width in mm, 0.4 if not given
    /// PROXKIT_DEVIATION_MM   how far paths may stray from centre lines in mm, 0.05 if not given
    ///
    /// cargo test --lib check_sample_cards -- --ignored --nocapture
    /// ```
    ///
    /// Each card gets `<name>.png`, faded, with the strokes traced in magenta -
    /// curved as the editor draws them, squares at corner anchors and blue dots
    /// at smooth ones - and each region's box: cyan if it traced, red if it
    /// was not worth tracing (see `Settings::min_coverage`). `<name>.json` has
    /// the strokes' points. The editor never shows red regions, nor ones whose
    /// middle is in the bleed. Each red region gets
    /// `<name>.word<N>.png` too: the image, what the split took for ink, and
    /// the letters kept from that. A run prints a line per card.
    #[test]
    #[ignore]
    fn check_sample_cards() {
        let (Ok(samples), Ok(out)) = (std::env::var("PROXKIT_TEXT_SAMPLES"), std::env::var("PROXKIT_TEXT_OUT")) else {
            println!("Set PROXKIT_TEXT_SAMPLES and PROXKIT_TEXT_OUT to check sample cards.");
            return;
        };
        let settings = Settings::default()
            .with_overrides(&std::env::var("PROXKIT_TEXT_SETTINGS").unwrap_or_default())
            .expect("PROXKIT_TEXT_SETTINGS");
        if settings != Settings::default() {
            println!("{settings:?}");
        }
        let out = PathBuf::from(out);
        std::fs::create_dir_all(&out).expect("output folder");

        let samples = PathBuf::from(samples);
        let mut cards: Vec<PathBuf> = if samples.is_dir() {
            std::fs::read_dir(&samples)
                .expect("samples folder")
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                    ["png", "jpg", "jpeg", "webp"].contains(&extension.as_str())
                })
                .collect()
        } else {
            vec![samples]
        };
        cards.sort();
        for card in cards {
            check_card(&card, &out, &settings);
        }
    }

    /// A stroke as the editor draws it, in short straight pieces: a cubic
    /// between each pair of anchors, shaped by their handles.
    fn editor_curve(stroke: &Stroke) -> Vec<[[f32; 2]; 2]> {
        let n = stroke.points.len();
        let spans = if stroke.closed { n } else { n.saturating_sub(1) };
        let mut pieces = Vec::new();
        for i in 0..spans {
            let (a, b) = (stroke.points[i], stroke.points[(i + 1) % n]);
            let (p, q) = ([a.x, a.y], [b.x, b.y]);
            let c1 = a.handle_out.unwrap_or(p);
            let c2 = b.handle_in.unwrap_or(q);
            let mut previous = p;
            for step in 1..=24 {
                let t = step as f32 / 24.0;
                let u = 1.0 - t;
                let point = [
                    u * u * u * p[0] + 3.0 * u * u * t * c1[0] + 3.0 * u * t * t * c2[0] + t * t * t * q[0],
                    u * u * u * p[1] + 3.0 * u * u * t * c1[1] + 3.0 * u * t * t * c2[1] + t * t * t * q[1],
                ];
                pieces.push([previous, point]);
                previous = point;
            }
        }
        pieces
    }

    fn check_card(card: &Path, out: &Path, settings: &Settings) {
        let name = card.file_stem().unwrap().to_string_lossy().into_owned();
        let image = match image::open(card) {
            Ok(image) => image.into_rgb8(),
            Err(e) => return println!("{name}: could not open ({e})"),
        };
        let started = std::time::Instant::now();
        let found = detect::find_regions(&image, settings).expect("detection");
        let detected = started.elapsed();
        let words: Vec<Corners> = found.iter().map(|(_, corners)| *corners).collect();
        // A 0.4 mm pen, on a card with 3 mm bleed - or as PROXKIT_PEN_MM says.
        let pen_mm: f32 = std::env::var("PROXKIT_PEN_MM").ok().and_then(|v| v.parse().ok()).unwrap_or(0.4);
        let pen_width = pen_mm * image.width() as f32 / (63.0 + 2.0 * 3.0);
        let deviation_mm: f32 = std::env::var("PROXKIT_DEVIATION_MM").ok().and_then(|v| v.parse().ok()).unwrap_or(0.05);
        let deviation = deviation_mm * image.width() as f32 / (63.0 + 2.0 * 3.0);
        let traced = trace_regions(&image, &words, settings, pen_width, deviation);
        let typical = typical_height(&words);
        let empty: Vec<usize> = (0..words.len())
            .filter(|&i| traced[i].is_empty() || !worth_tracing(&image, &words[i], settings, typical))
            .collect();
        println!(
            "{name}: {} regions found in {:?}, {} not worth tracing {:?}, {} strokes, {} anchors, {:?} in all",
            words.len(),
            detected,
            empty.len(),
            empty,
            traced.iter().map(Vec::len).sum::<usize>(),
            traced.iter().flatten().map(|stroke| stroke.points.len()).sum::<usize>(),
            started.elapsed()
        );

        let mut drawing = RgbImage::from_fn(image.width(), image.height(), |x, y| {
            let [r, g, b] = image.get_pixel(x, y).0;
            Rgb([r / 3 + 160, g / 3 + 160, b / 3 + 160])
        });
        let thickness = 2;
        let mut line = |a: [f32; 2], b: [f32; 2], colour: Rgb<u8>| {
            let steps = ((b[0] - a[0]).abs().max((b[1] - a[1]).abs()) as usize).max(1);
            for step in 0..=steps {
                let t = step as f32 / steps as f32;
                let (x, y) = ((a[0] + (b[0] - a[0]) * t) as i64, (a[1] + (b[1] - a[1]) * t) as i64);
                for dy in 0..thickness {
                    for dx in 0..thickness {
                        let (px, py) = (x + dx, y + dy);
                        if px >= 0 && py >= 0 && (px as u32) < drawing.width() && (py as u32) < drawing.height() {
                            drawing.put_pixel(px as u32, py as u32, colour);
                        }
                    }
                }
            }
        };
        let mut outline = |corners: &Corners, colour: Rgb<u8>| {
            for side in 0..4 {
                line(corners[side], corners[(side + 1) % 4], colour);
            }
        };
        for (index, corners) in words.iter().enumerate() {
            let colour = if empty.contains(&index) { Rgb([230, 30, 30]) } else { Rgb([0, 170, 230]) };
            outline(corners, colour);
        }
        for strokes in &traced {
            for stroke in strokes {
                for segment in editor_curve(stroke) {
                    line(segment[0], segment[1], Rgb([230, 0, 120]));
                }
            }
        }
        // The points: squares for corners, dots for curve points.
        for point in traced.iter().flatten().flat_map(|stroke| &stroke.points) {
            let [x, y] = [point.x, point.y];
            if point.smooth {
                line([x - 1.0, y], [x + 1.0, y], Rgb([0, 110, 255]));
            } else {
                let r = 3.0;
                for (a, b) in [([-r, -r], [r, -r]), ([r, -r], [r, r]), ([r, r], [-r, r]), ([-r, r], [-r, -r])] {
                    line([x + a[0], y + a[1]], [x + b[0], y + b[1]], Rgb([20, 20, 20]));
                }
            }
        }
        drawing.save(out.join(format!("{name}.png"))).expect("save drawing");
        // The strokes themselves, for drawing up close elsewhere.
        let strokes_json: Vec<serde_json::Value> = traced
            .iter()
            .flatten()
            .map(|stroke| {
                serde_json::json!({
                    "closed": stroke.closed,
                    "points": stroke
                        .points
                        .iter()
                        .map(|p| serde_json::json!({ "at": [p.x, p.y], "in": p.handle_in, "out": p.handle_out, "smooth": p.smooth }))
                        .collect::<Vec<_>>(),
                })
            })
            .collect();
        std::fs::write(out.join(format!("{name}.json")), serde_json::to_string(&strokes_json).unwrap()).expect("save strokes");

        for &index in &empty {
            let [[left, top], _, [right, bottom], _] = words[index];
            println!("  word {index}: ({left:.0}, {top:.0}) to ({right:.0}, {bottom:.0})");
            let Some(mask) = mask::word_mask(&image, &words[index], settings, typical_height(&words), true) else {
                println!("  word {index}: too small to cut out");
                continue;
            };
            let (width, height) = (mask.ink.width as u32, mask.ink.height as u32);
            let scale = (160 / height.max(1)).max(1);
            let panel = |x: u32, y: u32, which: usize| -> Rgb<u8> {
                let (sx, sy) = ((x / scale) as i64, (y / scale) as i64);
                match which {
                    0 => {
                        let [ix, iy] = mask.to_image(sx as f32 + 0.5, sy as f32 + 0.5);
                        let ix = (ix as u32).min(image.width() - 1);
                        let iy = (iy as u32).min(image.height() - 1);
                        *image.get_pixel(ix, iy)
                    }
                    1 if mask.candidates.get(sx, sy) => Rgb([0, 0, 0]),
                    2 if mask.ink.get(sx, sy) => Rgb([0, 0, 0]),
                    _ => Rgb([255, 255, 255]),
                }
            };
            let (w, h) = (width * scale, height * scale);
            let sheet = RgbImage::from_fn(w * 3 + 20, h, |x, y| match x {
                x if x < w => panel(x, y, 0),
                x if x >= w + 10 && x < 2 * w + 10 => panel(x - w - 10, y, 1),
                x if x >= 2 * w + 20 => panel(x - 2 * w - 20, y, 2),
                _ => Rgb([255, 0, 255]),
            });
            sheet.save(out.join(format!("{name}.word{index}.png"))).expect("save word");
        }
    }
}


