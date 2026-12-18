//! Card Art's smart select: picking out part of the card image - an object,
//! or a patch of one colour - to make an area of.
//!
//! The frontend stretches the image over the card knowing its proportions,
//! not its pixels, so places it sends are fractions of the image's width and
//! height, and the deviation a fraction of its width. What comes back is in
//! the image's pixels, with its size alongside, as text tracing's does.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use ts_rs::TS;

use super::card_text::{traced_point, ImagePoint, TracedPoint};
use crate::segment::{self, Seed, Selection};

/// How far the object select model's download has got, in bytes.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct ModelDownload {
    pub received: u32,
    pub total: u32,
}

/// A piece of an object selection: the object at a click, or in the box
/// between two corners - as fractions of the image's width and height -
/// added to the selection or cut out of it.
#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct ObjectPiece {
    pub corners: Vec<ImagePoint>,
    pub subtract: bool,
    /// Which of the masks a click could mean, from the smallest; the one the
    /// model rates best if none.
    pub size: Option<u32>,
}

/// A click of the magic wand, as fractions of the image's width and height:
/// what it picks is added, or taken away.
#[derive(Debug, Clone, Copy, Deserialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct WandClick {
    pub x: f32,
    pub y: f32,
    pub subtract: bool,
}

/// What smart select picked out: the edges of an area, in image pixels.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct SmartSelection {
    /// The image's size in pixels.
    pub width: u32,
    pub height: u32,
    /// Each piece's outside, largest first, followed by its holes.
    pub rings: Vec<Vec<TracedPoint>>,
    /// The masks object select had to choose from for the last piece - a
    /// click could mean a small part or the whole - and which it took,
    /// counting from the smallest.
    pub candidates: u32,
    pub chosen: u32,
}

impl From<Selection> for SmartSelection {
    fn from(selection: Selection) -> SmartSelection {
        SmartSelection {
            width: selection.width,
            height: selection.height,
            rings: selection.rings.into_iter().map(|ring| ring.into_iter().map(traced_point).collect()).collect(),
            candidates: selection.candidates as u32,
            chosen: selection.chosen as u32,
        }
    }
}

/// Where the object select model is kept.
fn models(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| format!("Could not find the app's data folder: {e}"))?;
    Ok(segment::model_folder(&data))
}

/// Image work is slow next to an IPC call, so it runs off the async runtime.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Smart select stopped unexpectedly: {e}"))?
}

/// Whether object select's model has been downloaded.
#[tauri::command]
pub fn object_model_ready(app: AppHandle) -> Result<bool, String> {
    Ok(segment::model_ready(&models(&app)?))
}

/// Downloads object select's model, telling `on_progress` how far it has got.
#[tauri::command]
pub async fn download_object_model(app: AppHandle, on_progress: Channel<ModelDownload>) -> Result<(), String> {
    let folder = models(&app)?;
    // A message a percent, not one for every piece of the file.
    let mut last_percent = None;
    segment::download_model(&folder, |received, total| {
        let percent = received * 100 / total.max(1);
        if last_percent != Some(percent) {
            last_percent = Some(percent);
            let _ = on_progress.send(ModelDownload { received: received as u32, total: total as u32 });
        }
    })
    .await
}

/// Gets object select ready for the card image at `path` - loads the model
/// and reads the image - so the first click is quick.
#[tauri::command]
pub async fn prepare_object_select(app: AppHandle, path: String) -> Result<(), String> {
    let folder = models(&app)?;
    off_thread(move || segment::prepare(&folder, &path)).await
}

/// What `pieces` select in the card image at `path`, in turn: the object
/// at each click, or in each box, added or cut out. A single piece is what a
/// click there would select, for showing before it is made - a `preview`,
/// whose masks are kept apart from the pieces clicked. Edges stray at most
/// `deviation`, a fraction of the image's width; holes are filled in unless
/// `holes`.
#[tauri::command]
pub async fn select_object(
    app: AppHandle,
    path: String,
    pieces: Vec<ObjectPiece>,
    deviation: f32,
    holes: bool,
    preview: bool,
) -> Result<SmartSelection, String> {
    let folder = models(&app)?;
    let pieces: Vec<segment::ObjectPiece> = pieces
        .into_iter()
        .map(|piece| match piece.corners.len() {
            1 | 2 => Ok(segment::ObjectPiece {
                corners: piece.corners.iter().map(|c| [c.x, c.y]).collect(),
                subtract: piece.subtract,
                size: piece.size.map(|size| size as usize),
            }),
            n => Err(format!("A piece is a click or a box, not {n} corners.")),
        })
        .collect::<Result<_, _>>()?;
    off_thread(move || segment::select_object(&folder, &path, &pieces, deviation.max(0.0), holes, preview).map(SmartSelection::from)).await
}

/// What the magic wand's `clicks` select in the card image at `path`, in
/// turn: colours within `tolerance` (out of 255) of each clicked one, only
/// where they touch it if `contiguous`. As `select_object` otherwise.
#[tauri::command]
pub async fn select_colour(
    path: String,
    clicks: Vec<WandClick>,
    tolerance: f32,
    contiguous: bool,
    deviation: f32,
    holes: bool,
) -> Result<SmartSelection, String> {
    off_thread(move || {
        let seeds: Vec<Seed> = clicks.iter().map(|c| Seed { x: c.x, y: c.y, subtract: c.subtract }).collect();
        segment::select_colour(&path, &seeds, tolerance, contiguous, deviation.max(0.0), holes).map(SmartSelection::from)
    })
    .await
}
