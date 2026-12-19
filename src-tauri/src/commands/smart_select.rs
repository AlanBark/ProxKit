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
use crate::segment::{self, EdgeSettings, Seed, Selection};

/// Which model object select finds things with: MobileSAM, quick on the
/// processor, or SAM 2.1 Large, far finer, on the graphics card.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/types/generated/")]
pub enum ObjectModel {
    MobileSam,
    Sam21Large,
}

impl From<ObjectModel> for segment::ObjectModel {
    fn from(model: ObjectModel) -> segment::ObjectModel {
        match model {
            ObjectModel::MobileSam => segment::ObjectModel::MobileSam,
            ObjectModel::Sam21Large => segment::ObjectModel::Sam21Large,
        }
    }
}

/// How far an object select model's download has got, in bytes.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct ModelDownload {
    pub received: u32,
    pub total: u32,
}

/// A piece of an object selection: the object at a click - as fractions of
/// the image's width and height - added to the selection or cut out of it.
#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct ObjectPiece {
    pub point: ImagePoint,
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

/// How a selection's edges are traced. Lengths are fractions of the image's width.
#[derive(Debug, Clone, Copy, Deserialize, TS)]
#[ts(export, export_to = "../../src/types/generated/")]
pub struct SelectionEdges {
    /// How far edges may stray from the masks'.
    pub deviation: f32,
    /// Whether holes are kept, rather than filled in.
    pub holes: bool,
    /// How far out to grow the selection first - for cutting it out of an
    /// area, past where the two meet.
    pub grow: f32,
}

impl From<SelectionEdges> for EdgeSettings {
    fn from(edges: SelectionEdges) -> EdgeSettings {
        EdgeSettings { deviation: edges.deviation.max(0.0), holes: edges.holes, grow: edges.grow.max(0.0) }
    }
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

/// Where the object select models are kept.
fn models(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| format!("Could not find the app's data folder: {e}"))?;
    Ok(segment::models_folder(&data))
}

/// Image work is slow next to an IPC call, so it runs off the async runtime.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Smart select stopped unexpectedly: {e}"))?
}

/// Whether an object select model has been downloaded.
#[tauri::command]
pub fn object_model_ready(app: AppHandle, model: ObjectModel) -> Result<bool, String> {
    Ok(segment::model_ready(&models(&app)?, model.into()))
}

/// Downloads an object select model, telling `on_progress` how far it has got.
#[tauri::command]
pub async fn download_object_model(app: AppHandle, model: ObjectModel, on_progress: Channel<ModelDownload>) -> Result<(), String> {
    let folder = models(&app)?;
    // A message a percent, not one for every piece of the file.
    let mut last_percent = None;
    segment::download_model(&folder, model.into(), |received, total| {
        let percent = received * 100 / total.max(1);
        if last_percent != Some(percent) {
            last_percent = Some(percent);
            let _ = on_progress.send(ModelDownload { received: received as u32, total: total as u32 });
        }
    })
    .await
}

/// Gets object select ready for the card image at `path` - loads `model`
/// and reads the image - so the first click is quick. Whether the model runs
/// on the graphics card.
#[tauri::command]
pub async fn prepare_object_select(app: AppHandle, model: ObjectModel, path: String) -> Result<bool, String> {
    let folder = models(&app)?;
    off_thread(move || segment::prepare(&folder, model.into(), &path)).await
}

/// What `pieces` select in the card image at `path`, in turn, found by
/// `model`: the object at each click, added or cut out. A single piece is what a
/// click there would select, for showing before it is made - a `preview`,
/// whose masks are kept apart from the pieces clicked. Its edges are traced
/// as `edges` says.
#[tauri::command]
pub async fn select_object(
    app: AppHandle,
    model: ObjectModel,
    path: String,
    pieces: Vec<ObjectPiece>,
    edges: SelectionEdges,
    preview: bool,
) -> Result<SmartSelection, String> {
    let folder = models(&app)?;
    let pieces: Vec<segment::ObjectPiece> = pieces
        .into_iter()
        .map(|piece| segment::ObjectPiece {
            point: [piece.point.x, piece.point.y],
            subtract: piece.subtract,
            size: piece.size.map(|size| size as usize),
        })
        .collect();
    let model = model.into();
    off_thread(move || segment::select_object(&folder, model, &path, &pieces, edges.into(), preview).map(SmartSelection::from)).await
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
    edges: SelectionEdges,
) -> Result<SmartSelection, String> {
    off_thread(move || {
        let seeds: Vec<Seed> = clicks.iter().map(|c| Seed { x: c.x, y: c.y, subtract: c.subtract }).collect();
        segment::select_colour(&path, &seeds, tolerance, contiguous, edges.into()).map(SmartSelection::from)
    })
    .await
}
