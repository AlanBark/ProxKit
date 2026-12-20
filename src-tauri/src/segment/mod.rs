//! Card Art's smart select: picking out part of the card image as an area.
//!
//! - Object select: Segment Anything finds the object clicked - as MobileSAM
//!   (`sam`), quick on the processor, or SAM 2.1 Large (`sam2`), far finer,
//!   on the graphics card. Each model is downloaded on first use (`model`).
//! - Magic wand: the pixels near the clicked colour (`wand`).
//!
//! As in Photoshop, a selection is built from pieces: each click finds its
//! piece on its own, which is then added to the selection or cut out of it
//! (`combine`), so a click changes only what it touches - and two pieces that
//! meet join cleanly. The selection's edge is then traced and fitted as
//! pen-tool paths (`outline`), in the card image's own pixels.
//!
//! Both work on the image at the encoder's size, 1024 pixels on its longer
//! side - about a tenth of a millimetre a pixel on a card - which is kept
//! between clicks, as is the encoder's reading of it and the masks found for
//! each click: reading the image takes a third of a second, a new click a few
//! hundredths. SAM 2.1's masks are no finer a grid than MobileSAM's, but
//! follow the art far more closely.

mod combine;
mod model;
mod outline;
mod sam;
mod sam2;
mod wand;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use rten_tensor::Tensor;

use crate::card_text::StrokePoint;
use crate::utils::image_file::open_image;

pub use model::{models_folder, ObjectModel};
pub use wand::Seed;

use outline::{outline, soften, OutlineSettings};
use sam::{Candidate, Prompt, Working};

/// Pieces of a selection, and holes in it, smaller than this many working
/// pixels - about half a square millimetre on a card - are left out.
const MIN_AREA: usize = 60;

/// A selection's edges, in the original image's pixels.
pub struct Selection {
    /// The image's size in pixels.
    pub width: u32,
    pub height: u32,
    /// Each piece's outside, largest first, followed by its holes.
    pub rings: Vec<Vec<StrokePoint>>,
    /// The masks there were to choose from, and which this is, counting from
    /// the smallest.
    pub candidates: usize,
    pub chosen: usize,
}

/// Which image file, as it was: a file replaced since is read again.
#[derive(Clone, PartialEq)]
struct ImageKey {
    path: String,
    modified: Option<SystemTime>,
    len: u64,
}

impl ImageKey {
    fn of(path: &str) -> Result<ImageKey, String> {
        let meta = std::fs::metadata(path).map_err(|e| format!("Could not open the card image: {e}"))?;
        Ok(ImageKey { path: path.to_string(), modified: meta.modified().ok(), len: meta.len() })
    }
}

/// The last image worked on, at the working size.
fn working(path: &str) -> Result<(ImageKey, Arc<Working>), String> {
    static KEPT: Mutex<Option<(ImageKey, Arc<Working>)>> = Mutex::new(None);
    let key = ImageKey::of(path)?;
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, working)) = kept.as_ref() {
        if *at == key {
            return Ok((key, working.clone()));
        }
    }
    let working = Arc::new(Working::new(&open_image(path)?));
    *kept = Some((key.clone(), working.clone()));
    Ok((key, working))
}

/// Whether `model` has been downloaded into `models`.
pub fn model_ready(models: &Path, model: ObjectModel) -> bool {
    let files = model.files();
    files.is_ready(&files.folder(models))
}

/// Downloads whatever of `model` is not in `models` yet, calling `progress`
/// with the bytes there so far and the bytes all told as it goes.
pub async fn download_model(models: &Path, model: ObjectModel, progress: impl FnMut(u64, u64)) -> Result<(), String> {
    let files = model.files();
    model::download(files, &files.folder(models), progress).await
}

/// An object select model, loaded.
#[derive(Clone)]
enum Finder {
    Mobile(Arc<model::Sam>),
    Sam2(Arc<sam2::Sam2>),
}

impl Finder {
    fn load(models: &Path, model: ObjectModel) -> Result<Finder, String> {
        let folder = model.files().folder(models);
        Ok(match model {
            ObjectModel::MobileSam => Finder::Mobile(model::load(&folder)?),
            ObjectModel::Sam21Large => Finder::Sam2(sam2::load(&folder)?),
        })
    }

    fn model(&self) -> ObjectModel {
        match self {
            Finder::Mobile(_) => ObjectModel::MobileSam,
            Finder::Sam2(_) => ObjectModel::Sam21Large,
        }
    }

    /// What the model makes of the image at `path`, whose working image is `working`.
    fn read(&self, path: &str, working: &Working) -> Result<Reading, String> {
        Ok(match self {
            Finder::Mobile(sam) => Reading::Mobile(sam::embed(sam, working)?),
            // Read from the image at its own size, as SAM 2 reads it.
            Finder::Sam2(sam2) => Reading::Sam2(sam2::embed(sam2, &open_image(path)?)?),
        })
    }

    /// The masks a click at `click`, a fraction of the image's width and
    /// height, could mean, smallest first.
    fn candidates(&self, reading: &Reading, working: &Working, click: [f32; 2]) -> Result<Vec<Candidate>, String> {
        match (self, reading) {
            (Finder::Mobile(sam), Reading::Mobile(embedding)) => {
                sam::candidates(sam, embedding, working, &Prompt { points: vec![(working.at(click), true)], rect: None })
            }
            (Finder::Sam2(sam2), Reading::Sam2(features)) => sam2::candidates(sam2, features, working, click),
            _ => Err("Object select read the card with another model.".into()),
        }
    }
}

/// What a model's encoder makes of an image, for its decoder to work against.
enum Reading {
    Mobile(Tensor<f32>),
    Sam2(sam2::Features),
}

/// Each model's reading of the last image it was used on.
fn reading(finder: &Finder, key: &ImageKey, path: &str, working: &Working) -> Result<Arc<Reading>, String> {
    static KEPT: Mutex<Vec<(ObjectModel, ImageKey, Arc<Reading>)>> = Mutex::new(Vec::new());
    let model = finder.model();
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((_, _, reading)) = kept.iter().find(|(m, at, _)| *m == model && at == key) {
        return Ok(reading.clone());
    }
    let reading = Arc::new(finder.read(path, working)?);
    kept.retain(|(m, _, _)| *m != model);
    kept.push((model, key.clone(), reading.clone()));
    Ok(reading)
}

/// Gets object select ready for the image at `path`: loads `model` from
/// `models` and reads the image, so the first click is quick. Whether the
/// model runs on the graphics card.
pub fn prepare(models: &Path, model: ObjectModel, path: &str) -> Result<bool, String> {
    let finder = Finder::load(models, model)?;
    let (key, working) = working(path)?;
    let reading = reading(&finder, &key, path, &working)?;
    match &finder {
        Finder::Mobile(_) => Ok(false),
        Finder::Sam2(sam2) => {
            // The graphics card's first click sets it up, which takes half a
            // second: done now, not on the first click.
            finder.candidates(&reading, &working, [0.5, 0.5])?;
            Ok(sam2.on_gpu)
        }
    }
}

/// `rings`, in working pixels, as the original image's.
fn to_image(rings: Vec<Vec<StrokePoint>>, working: &Working) -> Vec<Vec<StrokePoint>> {
    let s = 1.0 / working.scale;
    let scale = |[x, y]: [f32; 2]| [x * s, y * s];
    rings
        .into_iter()
        .map(|ring| {
            ring.into_iter()
                .map(|p| StrokePoint {
                    x: p.x * s,
                    y: p.y * s,
                    handle_in: p.handle_in.map(scale),
                    handle_out: p.handle_out.map(scale),
                    smooth: p.smooth,
                })
                .collect()
        })
        .collect()
}

impl Working {
    /// A place given as fractions of the image's width and height, in working pixels.
    fn at(&self, [x, y]: [f32; 2]) -> [f32; 2] {
        let (width, height) = self.size();
        [x * width as f32, y * height as f32]
    }
}

/// A piece of an object selection: the object at a click, added to the
/// selection or cut out of it.
#[derive(Clone, Debug)]
pub struct ObjectPiece {
    /// Where, as fractions of the image's width and height.
    pub point: [f32; 2],
    pub subtract: bool,
    /// Which of the masks a click could mean, from the smallest; the one the
    /// model rates best if not given.
    pub size: Option<usize>,
}

/// A click, to the micron of a card, for telling it was asked before.
type PieceKey = [i64; 2];

/// Pieces whose masks are kept, for the model and image they were found by, and
/// previews: the points the pointer has been over, kept apart so that moving
/// it about never pushes out the pieces clicked.
const KEPT_PIECES: usize = 48;
const KEPT_PREVIEWS: usize = 8;

type Kept = Vec<(PieceKey, Arc<Vec<Candidate>>)>;

/// The model and image pieces were found by.
type FoundBy = (ObjectModel, ImageKey);

/// The entry for `key` in `kept`, made the most recently used.
fn take_from(kept: &mut Kept, key: &PieceKey) -> Option<(PieceKey, Arc<Vec<Candidate>>)> {
    let found = kept.iter().position(|(k, _)| k == key)?;
    Some(kept.remove(found))
}

/// Keeps an entry, the oldest going once there are more than `most`.
fn keep(kept: &mut Kept, entry: (PieceKey, Arc<Vec<Candidate>>), most: usize) {
    kept.push(entry);
    if kept.len() > most {
        kept.remove(0);
    }
}

/// The masks for a click, found once and kept: the selection is put
/// together again on every click, from every piece of it. A click on a point
/// just previewed takes the preview's masks.
fn piece_candidates(
    finder: &Finder,
    key: &ImageKey,
    working: &Working,
    reading: &Reading,
    point: [f32; 2],
    preview: bool,
) -> Result<Arc<Vec<Candidate>>, String> {
    static KEPT: Mutex<Option<(FoundBy, Kept, Kept)>> = Mutex::new(None);
    let piece_key: PieceKey = point.map(|v| (v * 1e6).round() as i64);
    let found_by: FoundBy = (finder.model(), key.clone());
    {
        let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((at, pieces, previews)) = kept.as_mut() {
            if *at == found_by {
                if let Some(entry) = take_from(pieces, &piece_key) {
                    let candidates = entry.1.clone();
                    pieces.push(entry);
                    return Ok(candidates);
                }
                if let Some(entry) = take_from(previews, &piece_key) {
                    let candidates = entry.1.clone();
                    if preview {
                        previews.push(entry);
                    } else {
                        keep(pieces, entry, KEPT_PIECES);
                    }
                    return Ok(candidates);
                }
            }
        }
    }
    let candidates = Arc::new(finder.candidates(reading, working, point)?);
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if kept.as_ref().map_or(true, |(at, _, _)| *at != found_by) {
        *kept = Some((found_by, Vec::new(), Vec::new()));
    }
    let (_, pieces, previews) = kept.as_mut().unwrap();
    if preview {
        keep(previews, (piece_key, candidates.clone()), KEPT_PREVIEWS);
    } else {
        keep(pieces, (piece_key, candidates.clone()), KEPT_PIECES);
    }
    Ok(candidates)
}

use combine::Building;

/// How a selection's edges are traced.
#[derive(Clone, Copy, Debug)]
pub struct EdgeSettings {
    /// How far edges may stray from the masks', as a fraction of the image's width.
    pub deviation: f32,
    /// Whether holes are kept, rather than filled in. Holes cut out on
    /// purpose, by Alt-clicks, are kept either way.
    pub holes: bool,
    /// How far out to grow the selection first, as a fraction of the image's width.
    pub grow: f32,
}

/// The edges round a selection, in the original image's pixels.
fn edges(mut selection: Building, working: &Working, settings: EdgeSettings) -> Result<Vec<Vec<StrokePoint>>, String> {
    if !settings.holes {
        selection.fill_holes();
    }
    let mut field = selection.field;
    // Never added to: out, by a finite amount, for tracing.
    field.iter_mut().filter(|v| v.is_infinite()).for_each(|v| *v = -1.0);
    let (width, height) = working.size();
    combine::grow(&mut field, width, height, settings.grow.max(0.0) * width as f32);
    // Whatever holes are left are wanted.
    let settings = OutlineSettings { min_area: MIN_AREA, deviation: settings.deviation * width as f32, holes: true };
    Ok(to_image(outline(&field, width, height, 0.0, &settings)?, working))
}

/// The selection `pieces` make, in turn, found by `model`: each added or cut
/// out, then traced as `edges` says. The selection's `candidates` and
/// `chosen` are the last piece's.
///
/// Places are given as fractions of the image's width and height, and the
/// deviation as a fraction of its width: the editor stretches the image over
/// the card, so it knows the image's proportions, not its pixels. A single
/// piece is what a click there would select, for showing before it is made:
/// a `preview`, kept apart from the pieces clicked.
pub fn select_object(
    models: &Path,
    model: ObjectModel,
    path: &str,
    pieces: &[ObjectPiece],
    edges: EdgeSettings,
    preview: bool,
) -> Result<Selection, String> {
    let finder = Finder::load(models, model)?;
    let (key, working) = working(path)?;
    let reading = reading(&finder, &key, path, &working)?;
    let (width, height) = working.size();
    let mut selection = Building::new(width, height);
    let (mut candidates, mut chosen) = (0, 0);
    for piece in pieces {
        let offered = piece_candidates(&finder, &key, &working, &reading, piece.point, preview)?;
        let best = offered.iter().enumerate().max_by(|a, b| a.1.score.total_cmp(&b.1.score)).map(|(i, _)| i);
        let Some(pick) = piece.size.filter(|&i| i < offered.len()).or(best) else { continue };
        let field = offered[pick].field(&working);
        if piece.subtract {
            selection.subtract(&field);
        } else {
            selection.add(&field);
        }
        (candidates, chosen) = (offered.len(), pick);
    }
    Ok(Selection {
        width: working.width,
        height: working.height,
        rings: self::edges(selection, &working, edges)?,
        candidates,
        chosen,
    })
}

/// What the wand's clicks select, in turn: each takes in the colours within
/// `tolerance` (out of 255) of the one clicked - only where they touch it if
/// `contiguous` - and adds them to the selection or cuts them out of it. As
/// `select_object` otherwise.
pub fn select_colour(path: &str, seeds: &[Seed], tolerance: f32, contiguous: bool, edges: EdgeSettings) -> Result<Selection, String> {
    let (_, working) = working(path)?;
    let (width, height) = working.size();
    let mut selection = Building::new(width, height);
    for seed in seeds {
        let [x, y] = working.at([seed.x, seed.y]);
        let Some(picked) = wand::pick(&working.image, x, y, tolerance.clamp(0.0, 255.0), contiguous) else { continue };
        // Softened, its edge where it crosses 0.
        let field: Vec<f32> = soften(&picked).into_iter().map(|v| v - 0.5).collect();
        if seed.subtract {
            selection.subtract(&field);
        } else {
            selection.add(&field);
        }
    }
    let rings = self::edges(selection, &working, edges)?;
    let candidates = usize::from(!rings.is_empty());
    Ok(Selection { width: working.width, height: working.height, rings, candidates, chosen: 0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    /// Edges straying at most `deviation`, holes kept, not grown.
    fn traced(deviation: f32) -> EdgeSettings {
        EdgeSettings { deviation, holes: true, grow: 0.0 }
    }

    /// A card-shaped image: a dark frame, a light box in it, and a red disc.
    fn card(path: &Path) {
        RgbImage::from_fn(630, 880, |x, y| {
            let (dx, dy) = (x as f32 - 315.0, y as f32 - 300.0);
            if dx * dx + dy * dy < 100.0 * 100.0 {
                Rgb([210, 30, 30])
            } else if (60..570).contains(&x) && (520..820).contains(&y) {
                Rgb([235, 230, 220])
            } else {
                Rgb([30, 40, 30])
            }
        })
        .save(path)
        .unwrap();
    }

    #[test]
    fn the_wand_selects_the_box_in_the_images_pixels() {
        let path = std::env::temp_dir().join(format!("proxkit-wand-{}.png", std::process::id()));
        card(&path);
        let selection = select_colour(
            path.to_str().unwrap(),
            &[Seed { x: 300.0 / 630.0, y: 700.0 / 880.0, subtract: false }],
            32.0,
            true,
            traced(1.0 / 630.0),
        )
        .unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!((selection.width, selection.height), (630, 880));
        assert_eq!(selection.rings.len(), 1);
        let ring = &selection.rings[0];
        assert_eq!(ring.len(), 4, "the box's corners");
        let xs: Vec<f32> = ring.iter().map(|p| p.x).collect();
        let ys: Vec<f32> = ring.iter().map(|p| p.y).collect();
        let near = |v: f32, want: f32| (v - want).abs() < 1.5;
        assert!(xs.iter().all(|&x| near(x, 60.0) || near(x, 570.0)), "{xs:?}");
        assert!(ys.iter().all(|&y| near(y, 520.0) || near(y, 820.0)), "{ys:?}");
    }

    #[test]
    fn grows_the_selection_when_asked() {
        let path = std::env::temp_dir().join(format!("proxkit-wand-grow-{}.png", std::process::id()));
        card(&path);
        let seeds = [Seed { x: 300.0 / 630.0, y: 700.0 / 880.0, subtract: false }];
        // Ten image pixels out all round; the working image is 1024 / 880 times the size.
        let grown = EdgeSettings { grow: 10.0 / 630.0, ..traced(1.0 / 630.0) };
        let selection = select_colour(path.to_str().unwrap(), &seeds, 32.0, true, grown).unwrap();
        let _ = std::fs::remove_file(&path);
        let ring = &selection.rings[0];
        let (left, right) = ring.iter().fold((f32::MAX, f32::MIN), |(l, r), p| (l.min(p.x), r.max(p.x)));
        let (top, bottom) = ring.iter().fold((f32::MAX, f32::MIN), |(t, b), p| (t.min(p.y), b.max(p.y)));
        let near = |v: f32, want: f32| (v - want).abs() < 1.5;
        assert!(near(left, 50.0) && near(right, 580.0), "{left} {right}");
        assert!(near(top, 510.0) && near(bottom, 830.0), "{top} {bottom}");
    }

    #[test]
    fn fill_holes_keeps_the_holes_alt_clicks_cut() {
        // A light box with a dark square in it, and a red square in that.
        let path = std::env::temp_dir().join(format!("proxkit-wand-holes-{}.png", std::process::id()));
        RgbImage::from_fn(600, 800, |x, y| {
            let inside = |a: u32, b: u32| (a..b).contains(&x) && (a..b).contains(&y);
            if inside(250, 350) {
                Rgb([200, 30, 30])
            } else if inside(150, 450) {
                Rgb([30, 30, 30])
            } else if inside(100, 500) {
                Rgb([235, 230, 220])
            } else {
                Rgb([30, 120, 30])
            }
        })
        .save(&path)
        .unwrap();
        let at = |x: f32, y: f32, subtract: bool| Seed { x: x / 600.0, y: y / 800.0, subtract };
        let filled = EdgeSettings { holes: false, ..traced(1.0 / 600.0) };
        // The light box with its holes filled in: one ring.
        let plain = select_colour(path.to_str().unwrap(), &[at(120.0, 120.0, false)], 32.0, true, filled).unwrap();
        // Then the red square cut out on purpose: kept as a hole.
        let cut = select_colour(path.to_str().unwrap(), &[at(120.0, 120.0, false), at(300.0, 300.0, true)], 32.0, true, filled).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(plain.rings.len(), 1);
        assert_eq!(cut.rings.len(), 2, "the box, and the hole cut in it");
    }

    #[test]
    fn the_wand_takes_away_what_alt_clicks_pick() {
        let path = std::env::temp_dir().join(format!("proxkit-wand-subtract-{}.png", std::process::id()));
        card(&path);
        let seeds = [
            // The frame, all round the box and the disc...
            Seed { x: 0.02, y: 0.02, subtract: false },
            // ...and the frame again, taken away.
            Seed { x: 0.02, y: 0.02, subtract: true },
        ];
        let selection = select_colour(path.to_str().unwrap(), &seeds, 32.0, true, traced(0.002)).unwrap();
        let _ = std::fs::remove_file(&path);
        assert!(selection.rings.is_empty());
        assert_eq!(selection.candidates, 0);
    }

    #[test]
    fn the_wand_joins_neighbouring_colours_across_the_line_between_them() {
        // Two colours side by side, a two-pixel dark line between them - as
        // where two painted areas meet.
        let path = std::env::temp_dir().join(format!("proxkit-wand-join-{}.png", std::process::id()));
        RgbImage::from_fn(600, 800, |x, y| {
            if !(100..700).contains(&y) || !(100..500).contains(&x) {
                Rgb([250, 250, 250])
            } else if x < 299 {
                Rgb([200, 40, 40])
            } else if x < 301 {
                Rgb([20, 20, 20])
            } else {
                Rgb([40, 40, 200])
            }
        })
        .save(&path)
        .unwrap();
        let at = |x: f32, y: f32| [x / 600.0, y / 800.0];
        let seeds: Vec<Seed> = [at(200.0, 400.0), at(400.0, 400.0)]
            .into_iter()
            .map(|[x, y]| Seed { x, y, subtract: false })
            .collect();
        let selection = select_colour(path.to_str().unwrap(), &seeds, 32.0, true, traced(1.0 / 600.0)).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(selection.rings.len(), 1, "one piece, with no crack down the middle");
        // Every anchor on the two colours' outside edge: no notch or bump where they meet.
        let on_edge = |x: f32, y: f32| {
            let near = |v: f32, want: f32| (v - want).abs() < 2.0;
            (near(x, 100.0) || near(x, 500.0)) && (99.0..=701.0).contains(&y)
                || (near(y, 100.0) || near(y, 700.0)) && (99.0..=501.0).contains(&x)
        };
        let anchors: Vec<(f32, f32)> = selection.rings[0].iter().map(|p| (p.x, p.y)).collect();
        assert!(anchors.iter().all(|&(x, y)| on_edge(x, y)), "{anchors:?}");
    }

    /// Checks object select on a sample card, drawing what it found.
    ///
    /// ```text
    /// PROXKIT_SAM_MODELS     the models folder: mobilesam, sam2.1-hiera-large or both, as the app keeps them
    /// PROXKIT_SAM_MODEL      sam2 for SAM 2.1 Large; MobileSAM if not given
    /// PROXKIT_SAM_CARD       a card image
    /// PROXKIT_SAM_POINTS     clicks in the image's pixels, x,y;x,y;... - each its own selection
    /// PROXKIT_SAM_JOIN       optional clicks, x,y or x,y,size;..., added together into one selection
    /// PROXKIT_SAM_OUT        the folder to draw into
    /// PROXKIT_SAM_DEVIATION  how far edges may stray, in image pixels, 2 if not given
    ///
    /// cargo test --lib check_object_select -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn check_object_select() {
        let (Ok(models), Ok(card), Ok(points), Ok(out)) = (
            std::env::var("PROXKIT_SAM_MODELS"),
            std::env::var("PROXKIT_SAM_CARD"),
            std::env::var("PROXKIT_SAM_POINTS"),
            std::env::var("PROXKIT_SAM_OUT"),
        ) else {
            println!("Set PROXKIT_SAM_MODELS, PROXKIT_SAM_CARD, PROXKIT_SAM_POINTS and PROXKIT_SAM_OUT.");
            return;
        };
        let models = Path::new(&models);
        let out = Path::new(&out);
        let model = match std::env::var("PROXKIT_SAM_MODEL").as_deref() {
            Ok("sam2") => ObjectModel::Sam21Large,
            _ => ObjectModel::MobileSam,
        };
        let started = std::time::Instant::now();
        let gpu = prepare(models, model, &card).unwrap();
        println!("{model:?} prepared in {:?}, on the {}", started.elapsed(), if gpu { "graphics card" } else { "processor" });
        let image = open_image(&card).unwrap();
        let (w, h) = (image.width() as f32, image.height() as f32);
        let deviation = std::env::var("PROXKIT_SAM_DEVIATION").ok().and_then(|d| d.parse::<f32>().ok()).unwrap_or(2.0) / w;
        let clicks = |list: &str| -> Vec<[f32; 2]> {
            list.split(';')
                .filter(|p| !p.trim().is_empty())
                .map(|p| {
                    let (x, y) = p.split_once(',').unwrap();
                    [x.trim().parse::<f32>().unwrap(), y.trim().parse::<f32>().unwrap()]
                })
                .collect()
        };
        let piece = |click: [f32; 2], size: Option<usize>| ObjectPiece { point: [click[0] / w, click[1] / h], subtract: false, size };

        // Scaling masks up here gives what MobileSAM's own export gives.
        if model == ObjectModel::MobileSam {
            let sam = model::load(&model.files().folder(models)).unwrap();
            let (_, working) = working(&card).unwrap();
            let embedding = sam::embed(&sam, &working).unwrap();
            let prompt = Prompt { points: Vec::new(), rect: Some([[100.0, 100.0], [400.0, 500.0]]) };
            let ours = sam::candidates(&sam, &embedding, &working, &prompt).unwrap()[0].field(&working);
            let theirs = sam::model_masks(&sam, &embedding, &working, &prompt)[0].clone();
            let most = ours.iter().zip(&theirs).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
            println!("scaled up here vs by the model: differ by at most {most:.5}");
        }

        for (n, click) in clicks(&points).into_iter().enumerate() {
            let started = std::time::Instant::now();
            let first = select_object(models, model, &card, &[piece(click, None)], traced(deviation), false).unwrap();
            println!("click {n}: {} masks, chose {}, in {:?}", first.candidates, first.chosen, started.elapsed());
            {
                let finder = Finder::load(models, model).unwrap();
                let (key, working) = working(&card).unwrap();
                let reading = reading(&finder, &key, &card, &working).unwrap();
                let offered = piece_candidates(&finder, &key, &working, &reading, [click[0] / w, click[1] / h], false).unwrap();
                let scores: Vec<String> = offered.iter().map(|c| format!("{:.3}", c.score)).collect();
                println!("  scores, smallest first: {}", scores.join(", "));
            }
            for choice in 0..first.candidates {
                let selection = select_object(models, model, &card, &[piece(click, Some(choice))], traced(deviation), false).unwrap();
                let anchors: usize = selection.rings.iter().map(Vec::len).sum();
                println!("  mask {choice}: {} rings, {anchors} anchors", selection.rings.len());
                draw(&image, &selection, &[click], &out.join(format!("click{n}_mask{choice}.png")));
            }
        }

        if let Ok(join) = std::env::var("PROXKIT_SAM_JOIN") {
            // x,y or x,y,size.
            let parsed: Vec<([f32; 2], Option<usize>)> = join
                .split(';')
                .map(|p| {
                    let v: Vec<&str> = p.split(',').map(str::trim).collect();
                    ([v[0].parse().unwrap(), v[1].parse().unwrap()], v.get(2).map(|s| s.parse().unwrap()))
                })
                .collect();
            let join: Vec<[f32; 2]> = parsed.iter().map(|(c, _)| *c).collect();
            let pieces: Vec<ObjectPiece> = parsed.iter().map(|&(c, size)| piece(c, size)).collect();
            let started = std::time::Instant::now();
            let joined = select_object(models, model, &card, &pieces, traced(deviation), false).unwrap();
            println!("joined {} clicks: {} rings, in {:?}", join.len(), joined.rings.len(), started.elapsed());
            draw(&image, &joined, &join, &out.join("joined.png"));

            // The same pieces simply laid together, for the cracks the join closes.
            let finder = Finder::load(models, model).unwrap();
            let (key, working) = working(&card).unwrap();
            let reading = reading(&finder, &key, &card, &working).unwrap();
            let (ww, wh) = working.size();
            let mut laid = Building::new(ww, wh);
            for p in &pieces {
                let offered = piece_candidates(&finder, &key, &working, &reading, p.point, false).unwrap();
                let best = offered.iter().enumerate().max_by(|a, b| a.1.score.total_cmp(&b.1.score)).unwrap().0;
                let pick = p.size.filter(|&i| i < offered.len()).unwrap_or(best);
                for (s, f) in laid.field.iter_mut().zip(offered[pick].field(&working)) {
                    *s = s.max(f);
                }
            }
            let laid = Selection {
                width: working.width,
                height: working.height,
                rings: edges(laid, &working, traced(deviation)).unwrap(),
                candidates: 0,
                chosen: 0,
            };
            println!("laid together without joining: {} rings", laid.rings.len());
            draw(&image, &laid, &join, &out.join("laid.png"));
        }
    }

    /// The image, faded, with the selection's edges drawn as the editor curves them.
    fn draw(image: &RgbImage, selection: &Selection, clicks: &[[f32; 2]], path: &Path) {
        let scale = 1000.0 / image.height() as f32;
        let mut out = image::imageops::resize(
            image,
            (image.width() as f32 * scale) as u32,
            1000,
            image::imageops::FilterType::Triangle,
        );
        for p in out.pixels_mut() {
            p.0 = p.0.map(|c| c / 2);
        }
        let mut dot = |x: f32, y: f32, colour: [u8; 3]| {
            let (x, y) = ((x * scale) as i64, (y * scale) as i64);
            if x >= 0 && y >= 0 && (x as u32) < out.width() && (y as u32) < out.height() {
                out.put_pixel(x as u32, y as u32, Rgb(colour));
            }
        };
        for ring in &selection.rings {
            let n = ring.len();
            for i in 0..n {
                let (a, b) = (ring[i], ring[(i + 1) % n]);
                let (p0, p3) = ([a.x, a.y], [b.x, b.y]);
                let p1 = a.handle_out.unwrap_or(p0);
                let p2 = b.handle_in.unwrap_or(p3);
                for step in 0..=200 {
                    let t = step as f32 / 200.0;
                    let u = 1.0 - t;
                    let x = u * u * u * p0[0] + 3.0 * u * u * t * p1[0] + 3.0 * u * t * t * p2[0] + t * t * t * p3[0];
                    let y = u * u * u * p0[1] + 3.0 * u * u * t * p1[1] + 3.0 * u * t * t * p2[1] + t * t * t * p3[1];
                    dot(x, y, [255, 0, 255]);
                }
                for dx in -1..=1 {
                    for dy in -1..=1 {
                        dot(a.x + dx as f32 / scale, a.y + dy as f32 / scale, [0, 255, 255]);
                    }
                }
            }
        }
        for click in clicks {
            for dx in -3..=3 {
                dot(click[0] + dx as f32 / scale, click[1], [255, 255, 0]);
                dot(click[0], click[1] + dx as f32 / scale, [255, 255, 0]);
            }
        }
        out.save(path).unwrap();
    }
}
