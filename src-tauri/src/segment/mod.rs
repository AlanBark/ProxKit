//! Card Art's smart select: picking out part of the card image as an area.
//!
//! - Object select: Segment Anything, as MobileSAM (`sam`), finds the object
//!   clicked, or in a box. Its model is downloaded on first use (`model`).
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
//! hundredths.

mod combine;
mod model;
mod outline;
mod sam;
mod wand;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use rten_tensor::Tensor;

use crate::card_text::StrokePoint;
use crate::utils::image_file::open_image;

pub use model::{download as download_model, folder as model_folder, is_ready as model_ready};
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

/// The encoder's reading of the last image object select was used on.
fn embedding(sam: &model::Sam, key: &ImageKey, working: &Working) -> Result<Arc<Tensor<f32>>, String> {
    static KEPT: Mutex<Option<(ImageKey, Arc<Tensor<f32>>)>> = Mutex::new(None);
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, embedding)) = kept.as_ref() {
        if at == key {
            return Ok(embedding.clone());
        }
    }
    let embedding = Arc::new(sam::embed(sam, working)?);
    *kept = Some((key.clone(), embedding.clone()));
    Ok(embedding)
}

/// Gets object select ready for the image at `path`: loads the model from
/// `models` and reads the image, so the first click is quick.
pub fn prepare(models: &Path, path: &str) -> Result<(), String> {
    let sam = model::load(models)?;
    let (key, working) = working(path)?;
    embedding(&sam, &key, &working).map(|_| ())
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

/// A piece of an object selection: the object at a click, or in a box,
/// added to the selection or cut out of it.
#[derive(Clone, Debug)]
pub struct ObjectPiece {
    /// One corner for a click, two for a box, as fractions of the image's
    /// width and height.
    pub corners: Vec<[f32; 2]>,
    pub subtract: bool,
    /// Which of the masks a click could mean, from the smallest; the one the
    /// model rates best if not given.
    pub size: Option<usize>,
}

/// A click or box, to the micron of a card, for telling it was asked before.
type PieceKey = Vec<[i64; 2]>;

/// Pieces whose masks are kept, for the image they were found in, and
/// previews: the points the pointer has been over, kept apart so that moving
/// it about never pushes out the pieces clicked.
const KEPT_PIECES: usize = 48;
const KEPT_PREVIEWS: usize = 8;

type Kept = Vec<(PieceKey, Arc<Vec<Candidate>>)>;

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

/// The masks for a click or box, found once and kept: the selection is put
/// together again on every click, from every piece of it. A click on a point
/// just previewed takes the preview's masks.
fn piece_candidates(
    sam: &model::Sam,
    key: &ImageKey,
    working: &Working,
    embedding: &Tensor<f32>,
    corners: &[[f32; 2]],
    preview: bool,
) -> Result<Arc<Vec<Candidate>>, String> {
    static KEPT: Mutex<Option<(ImageKey, Kept, Kept)>> = Mutex::new(None);
    let piece_key: PieceKey = corners.iter().map(|c| c.map(|v| (v * 1e6).round() as i64)).collect();
    {
        let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((at, pieces, previews)) = kept.as_mut() {
            if at == key {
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
    let prompt = match corners {
        [click] => Prompt { points: vec![(working.at(*click), true)], rect: None },
        [a, b] => Prompt { points: Vec::new(), rect: Some([working.at(*a), working.at(*b)]) },
        _ => return Err(format!("A piece is a click or a box, not {} corners.", corners.len())),
    };
    let candidates = Arc::new(sam::candidates(sam, embedding, working, &prompt)?);
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if kept.as_ref().map_or(true, |(at, _, _)| at != key) {
        *kept = Some((key.clone(), Vec::new(), Vec::new()));
    }
    let (_, pieces, previews) = kept.as_mut().unwrap();
    if preview {
        keep(previews, (piece_key, candidates.clone()), KEPT_PREVIEWS);
    } else {
        keep(pieces, (piece_key, candidates.clone()), KEPT_PIECES);
    }
    Ok(candidates)
}

/// A selection begun: nothing in it. Pieces' fields are finite everywhere,
/// so after the first is added none of this is left.
fn nothing(width: usize, height: usize) -> Vec<f32> {
    vec![f32::NEG_INFINITY; width * height]
}

/// The edges round a selection's field, in the original image's pixels.
fn edges(mut field: Vec<f32>, working: &Working, deviation: f32, holes: bool) -> Result<Vec<Vec<StrokePoint>>, String> {
    // Never added to: out, by a finite amount, for tracing.
    field.iter_mut().filter(|v| v.is_infinite()).for_each(|v| *v = -1.0);
    let (width, height) = working.size();
    let settings = OutlineSettings { min_area: MIN_AREA, deviation: deviation * width as f32, holes };
    Ok(to_image(outline(&field, width, height, 0.0, &settings)?, working))
}

/// The selection `pieces` make, in turn: each added or cut out. Edges stray
/// at most `deviation` from the masks'; holes are left out unless `holes`.
/// The selection's `candidates` and `chosen` are the last piece's.
///
/// Places are given as fractions of the image's width and height, and the
/// deviation as a fraction of its width: the editor stretches the image over
/// the card, so it knows the image's proportions, not its pixels. A single
/// piece is what a click there would select, for showing before it is made:
/// a `preview`, kept apart from the pieces clicked.
pub fn select_object(
    models: &Path,
    path: &str,
    pieces: &[ObjectPiece],
    deviation: f32,
    holes: bool,
    preview: bool,
) -> Result<Selection, String> {
    let sam = model::load(models)?;
    let (key, working) = working(path)?;
    let embedding = embedding(&sam, &key, &working)?;
    let (width, height) = working.size();
    let mut selection = nothing(width, height);
    let (mut candidates, mut chosen) = (0, 0);
    for piece in pieces {
        let offered = piece_candidates(&sam, &key, &working, &embedding, &piece.corners, preview)?;
        let best = offered.iter().enumerate().max_by(|a, b| a.1.score.total_cmp(&b.1.score)).map(|(i, _)| i);
        let Some(pick) = piece.size.filter(|&i| i < offered.len()).or(best) else { continue };
        let field = offered[pick].field(&working);
        if piece.subtract {
            combine::subtract(&mut selection, &field, width, height);
        } else {
            combine::add(&mut selection, &field, width, height);
        }
        (candidates, chosen) = (offered.len(), pick);
    }
    Ok(Selection {
        width: working.width,
        height: working.height,
        rings: edges(selection, &working, deviation, holes)?,
        candidates,
        chosen,
    })
}

/// What the wand's clicks select, in turn: each takes in the colours within
/// `tolerance` (out of 255) of the one clicked - only where they touch it if
/// `contiguous` - and adds them to the selection or cuts them out of it. As
/// `select_object` otherwise.
pub fn select_colour(
    path: &str,
    seeds: &[Seed],
    tolerance: f32,
    contiguous: bool,
    deviation: f32,
    holes: bool,
) -> Result<Selection, String> {
    let (_, working) = working(path)?;
    let (width, height) = working.size();
    let mut selection = nothing(width, height);
    for seed in seeds {
        let [x, y] = working.at([seed.x, seed.y]);
        let Some(picked) = wand::pick(&working.image, x, y, tolerance.clamp(0.0, 255.0), contiguous) else { continue };
        // Softened, its edge where it crosses 0.
        let field: Vec<f32> = soften(&picked).into_iter().map(|v| v - 0.5).collect();
        if seed.subtract {
            combine::subtract(&mut selection, &field, width, height);
        } else {
            combine::add(&mut selection, &field, width, height);
        }
    }
    let rings = edges(selection, &working, deviation, holes)?;
    let candidates = usize::from(!rings.is_empty());
    Ok(Selection { width: working.width, height: working.height, rings, candidates, chosen: 0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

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
            1.0 / 630.0,
            true,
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
    fn the_wand_takes_away_what_alt_clicks_pick() {
        let path = std::env::temp_dir().join(format!("proxkit-wand-subtract-{}.png", std::process::id()));
        card(&path);
        let seeds = [
            // The frame, all round the box and the disc...
            Seed { x: 0.02, y: 0.02, subtract: false },
            // ...and the frame again, taken away.
            Seed { x: 0.02, y: 0.02, subtract: true },
        ];
        let selection = select_colour(path.to_str().unwrap(), &seeds, 32.0, true, 0.002, true).unwrap();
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
        let selection = select_colour(path.to_str().unwrap(), &seeds, 32.0, true, 1.0 / 600.0, true).unwrap();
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
    /// PROXKIT_SAM_MODELS     a folder with image_encoder.onnx and mask_decoder.onnx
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
        let started = std::time::Instant::now();
        prepare(models, &card).unwrap();
        println!("prepared in {:?}", started.elapsed());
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
        let piece = |click: [f32; 2], size: Option<usize>| ObjectPiece { corners: vec![[click[0] / w, click[1] / h]], subtract: false, size };

        // Scaling masks up here gives what the model's own export gives.
        {
            let sam = model::load(models).unwrap();
            let (key, working) = working(&card).unwrap();
            let embedding = embedding(&sam, &key, &working).unwrap();
            let prompt = Prompt { points: Vec::new(), rect: Some([[100.0, 100.0], [400.0, 500.0]]) };
            let ours = sam::candidates(&sam, &embedding, &working, &prompt).unwrap()[0].field(&working);
            let theirs = sam::model_masks(&sam, &embedding, &working, &prompt)[0].clone();
            let most = ours.iter().zip(&theirs).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
            println!("scaled up here vs by the model: differ by at most {most:.5}");
        }

        for (n, click) in clicks(&points).into_iter().enumerate() {
            let started = std::time::Instant::now();
            let first = select_object(models, &card, &[piece(click, None)], deviation, true, false).unwrap();
            println!("click {n}: {} masks, chose {}, in {:?}", first.candidates, first.chosen, started.elapsed());
            for choice in 0..first.candidates {
                let selection = select_object(models, &card, &[piece(click, Some(choice))], deviation, true, false).unwrap();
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
            let joined = select_object(models, &card, &pieces, deviation, true, false).unwrap();
            println!("joined {} clicks: {} rings, in {:?}", join.len(), joined.rings.len(), started.elapsed());
            draw(&image, &joined, &join, &out.join("joined.png"));

            // The same pieces simply laid together, for the cracks the join closes.
            let sam = model::load(models).unwrap();
            let (key, working) = working(&card).unwrap();
            let embedding = embedding(&sam, &key, &working).unwrap();
            let (ww, wh) = working.size();
            let mut laid = nothing(ww, wh);
            for p in &pieces {
                let offered = piece_candidates(&sam, &key, &working, &embedding, &p.corners, false).unwrap();
                let best = offered.iter().enumerate().max_by(|a, b| a.1.score.total_cmp(&b.1.score)).unwrap().0;
                let pick = p.size.filter(|&i| i < offered.len()).unwrap_or(best);
                for (s, f) in laid.iter_mut().zip(offered[pick].field(&working)) {
                    *s = s.max(f);
                }
            }
            let laid = Selection {
                width: working.width,
                height: working.height,
                rings: edges(laid, &working, deviation, true).unwrap(),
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
