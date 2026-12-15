//! Card Art's text tracing: find the words on a card, then trace the centre
//! line of each letter in the words the user keeps, as pen strokes.
//!
//! Every number it can be tuned by is in `Settings`. The sample card check at
//! the end of this file runs the whole thing over a folder of cards and draws
//! what happened, which is how to tell what a setting needs to be.

mod detect;
mod mask;
mod settings;
mod skeleton;

use image::RgbImage;
use rayon::prelude::*;

pub use detect::Corners;
pub use settings::Settings;
pub use skeleton::Stroke;

/// What was found on the card.
pub struct FoundWords {
    /// The words, in lines of text in reading order.
    pub lines: Vec<Vec<Corners>>,
    /// What the detector took for words but looked like specks of artwork.
    pub specks: Vec<Corners>,
}

/// The words on the card, as level boxes: text on a card runs level, and the
/// tilted boxes ocrs would give - a slash tips 1/1's - cut the ends off letters.
pub fn find_text(image: &RgbImage, settings: &Settings) -> Result<FoundWords, String> {
    Ok(drop_specks(detect::find_words(image, settings)?, settings))
}

/// Sets aside what the detector takes for words in busy artwork: specks much
/// smaller than the card's text, each on a line of its own. Real small text -
/// the collector number, the artist - comes in lines of several words.
fn drop_specks(lines: Vec<Vec<Corners>>, settings: &Settings) -> FoundWords {
    let height = |corners: &Corners| mask::WordBox::from_corners(corners).text_height();
    let all: Vec<Corners> = lines.iter().flatten().copied().collect();
    let typical = typical_height(&all);
    let (lines, specks): (Vec<_>, Vec<_>) = lines
        .into_iter()
        .partition(|line| line.len() > 1 || line.iter().all(|c| height(c) >= settings.speck_height * typical));
    FoundWords { lines, specks: specks.into_iter().flatten().collect() }
}

/// The middle of the words' heights: the card's usual size of text.
fn typical_height(words: &[Corners]) -> f32 {
    let mut heights: Vec<f32> = words.iter().map(|c| mask::WordBox::from_corners(c).text_height()).collect();
    if heights.is_empty() {
        return 0.0;
    }
    let middle = heights.len() / 2;
    *heights.select_nth_unstable_by(middle, f32::total_cmp).1
}

/// The pen strokes down the middle of the letters in one word, in card image
/// pixels. Empty if nothing in the box looks like letters. `typical_height`
/// is the card's usual text height; see `mask::word_mask`.
fn trace_word(image: &RgbImage, corners: &Corners, settings: &Settings, typical_height: f32) -> Vec<Stroke> {
    let Some(word) = mask::word_mask(image, corners, settings, typical_height, true) else {
        return Vec::new();
    };
    let mut strokes = skeleton::strokes(&word.ink, word.stroke_width, settings);
    for stroke in &mut strokes {
        for point in &mut stroke.points {
            [point.x, point.y] = word.to_image(point.x, point.y);
        }
    }
    strokes
}

/// The strokes through the letters of each word, side by side.
pub fn trace_words(image: &RgbImage, words: &[Corners], settings: &Settings) -> Vec<Vec<Stroke>> {
    let typical = typical_height(words);
    words.par_iter().map(|corners| trace_word(image, corners, settings, typical)).collect()
}

/// Whether a found word has enough letters in it to be worth tracing, rather
/// than being a patch of frame or artwork texture the detector boxed.
fn worth_tracing(image: &RgbImage, corners: &Corners, settings: &Settings, typical_height: f32) -> bool {
    let Some(word) = mask::word_mask(image, corners, settings, typical_height, false) else {
        return false;
    };
    let shape = mask::WordBox::from_corners(corners);
    let area = 4.0 * shape.half_width * shape.half_height;
    word.ink.ink().count() as f32 >= settings.min_coverage * area
}

/// Leaves out the words not worth tracing - bits of frame and texture the
/// detector boxed - so they need not be deleted by hand. Cutting out a whole
/// card's words takes a few tens of milliseconds, so this is cheap.
pub fn drop_untraceable(image: &RgbImage, found: FoundWords, settings: &Settings) -> FoundWords {
    let words: Vec<Corners> = found.lines.iter().flatten().copied().collect();
    let typical = typical_height(&words);
    let worth: Vec<bool> = words.par_iter().map(|corners| worth_tracing(image, corners, settings, typical)).collect();
    let mut worth = worth.into_iter();
    let lines = found
        .lines
        .into_iter()
        .map(|line| line.into_iter().filter(|_| worth.next().unwrap_or(false)).collect::<Vec<_>>())
        .filter(|line| !line.is_empty())
        .collect();
    FoundWords { lines, specks: found.specks }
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
    fn sets_aside_lone_specks_but_keeps_small_text_in_lines_and_big_lone_words() {
        let text = vec![word(0.0, 0.0, 100.0, 40.0), word(110.0, 0.0, 80.0, 40.0)];
        let collector = vec![word(0.0, 200.0, 50.0, 15.0), word(60.0, 200.0, 50.0, 15.0)];
        let power = vec![word(300.0, 300.0, 60.0, 45.0)];
        let speck = word(500.0, 100.0, 12.0, 10.0);
        let lines = vec![text.clone(), vec![speck], collector.clone(), power.clone()];
        let found = drop_specks(lines, &Settings::default());
        assert_eq!(found.lines, vec![text, collector, power]);
        assert_eq!(found.specks, vec![speck]);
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
        let found = FoundWords { lines: vec![vec![letter, texture], vec![texture]], specks: Vec::new() };
        let kept = drop_untraceable(&image, found, &Settings::default());
        assert_eq!(kept.lines, vec![vec![letter]]);
    }

    /// Checks text tracing on sample cards, drawing what happened to each.
    ///
    /// ```text
    /// PROXKIT_TEXT_SAMPLES   a card image, or a folder of them
    /// PROXKIT_TEXT_OUT       the folder to draw into
    /// PROXKIT_TEXT_SETTINGS  optional changes to `Settings`, e.g. margin=0.5,spur=1.2
    ///
    /// cargo test --lib check_sample_cards -- --ignored --nocapture
    /// ```
    ///
    /// Each card gets `<name>.png`, faded, with the strokes traced in magenta -
    /// curved as the editor curves them, squares at corner points and blue dots
    /// at curve points - and each word's box: cyan if it traced, red if it was
    /// not worth tracing (see `Settings::min_coverage`), yellow if it was set
    /// aside as a speck. `<name>.json` has the strokes' points. The editor never shows red or
    /// yellow words, nor ones whose middle is in the bleed. Each red word gets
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
    /// through each pair of points, curving through curve points and leaving
    /// corners a third of the way towards the next point, as the editor does.
    fn editor_curve(stroke: &Stroke) -> Vec<[[f32; 2]; 2]> {
        let points: Vec<[f32; 2]> = stroke.points.iter().map(|p| [p.x, p.y]).collect();
        let n = points.len();
        let at = |i: i64| -> Option<usize> {
            if stroke.closed {
                Some(i.rem_euclid(n as i64) as usize)
            } else {
                (0..n as i64).contains(&i).then_some(i as usize)
            }
        };
        let spans = if stroke.closed { n } else { n.saturating_sub(1) };
        let mut pieces = Vec::new();
        for i in 0..spans {
            let (a, b) = (i, (i + 1) % n);
            let (p, q) = (points[a], points[b]);
            let third = |from: [f32; 2], to: [f32; 2]| [from[0] + (to[0] - from[0]) / 3.0, from[1] + (to[1] - from[1]) / 3.0];
            let control = |at_point: usize, previous: Option<usize>, next: Option<usize>, towards: [f32; 2]| -> [f32; 2] {
                let here = points[at_point];
                match (stroke.points[at_point].smooth, previous, next) {
                    (true, Some(before), Some(after)) => {
                        let (before, after) = (points[before], points[after]);
                        let tangent = [(after[0] - before[0]) / 6.0, (after[1] - before[1]) / 6.0];
                        let sign = if towards == after { 1.0 } else { -1.0 };
                        [here[0] + sign * tangent[0], here[1] + sign * tangent[1]]
                    }
                    _ => third(here, towards),
                }
            };
            let c1 = control(a, at(a as i64 - 1), at(a as i64 + 1), q);
            let c2 = control(b, at(b as i64 - 1), at(b as i64 + 1), p);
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
        let found = find_text(&image, settings).expect("detection");
        let words: Vec<Corners> = found.lines.iter().flatten().copied().collect();
        let traced = trace_words(&image, &words, settings);
        let typical = typical_height(&words);
        let empty: Vec<usize> = (0..words.len())
            .filter(|&i| traced[i].is_empty() || !worth_tracing(&image, &words[i], settings, typical))
            .collect();
        println!(
            "{name}: {} words, {} set aside as specks, {} not worth tracing {:?}, {} strokes, {:?}",
            words.len(),
            found.specks.len(),
            empty.len(),
            empty,
            traced.iter().map(Vec::len).sum::<usize>(),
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
        for speck in &found.specks {
            outline(speck, Rgb([230, 180, 0]));
        }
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
                    "points": stroke.points.iter().map(|p| serde_json::json!([p.x, p.y, p.smooth])).collect::<Vec<_>>(),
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

