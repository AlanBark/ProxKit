//! Object select's models: where they come from, where they are kept, and
//! loading them.
//!
//! - MobileSAM, about 45 MB, is quick on the processor: run by rten, as the
//!   text model is.
//! - SAM 2.1 Large, about 910 MB, finds far finer detail, but needs a
//!   graphics card to read a card quickly: run by ONNX Runtime (`sam2`).
//!
//! Neither is built into the app: that would make the installer many times
//! larger, and every update downloads the whole installer. Each is
//! downloaded the first time it is used, from a fixed revision, checked
//! against the hashes here, and kept.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rten::Model;
use sha2::{Digest, Sha256};

/// Which model object select finds things with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObjectModel {
    MobileSam,
    Sam21Large,
}

/// One of a model's files.
pub struct ModelFile {
    /// What it is kept as.
    pub name: &'static str,
    /// What it is called at the model's `source`.
    remote: &'static str,
    size: u64,
    sha256: &'static str,
}

/// A model's files, and where they come from.
pub struct ModelFiles {
    /// The folder they are kept in, under `models`.
    folder: &'static str,
    source: &'static str,
    pub files: &'static [ModelFile],
}

/// MobileSAM (Chaoning Zhang et al., Apache-2.0) exported to ONNX by Acly,
/// pinned to one revision so the files never change under the hashes. The
/// image encoder reads the whole image once; the mask decoder turns clicks
/// into masks against what the encoder made.
pub const MOBILE_SAM: ModelFiles = ModelFiles {
    folder: "mobilesam",
    source: "https://huggingface.co/Acly/MobileSAM/resolve/0d3b403339b4674a82493d5e97964dd78089ddc8",
    files: &[
        ModelFile {
            name: "image_encoder.onnx",
            remote: "mobile_sam_image_encoder.onnx",
            size: 28_157_093,
            sha256: "580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749",
        },
        ModelFile {
            name: "mask_decoder.onnx",
            remote: "sam_mask_decoder_multi.onnx",
            size: 16_496_559,
            sha256: "8976b90a87ba50a6a72217a5ff994f7d25ce16f2229fcc1ed259e1294c622ffe",
        },
    ],
};

/// SAM 2.1 Large (Meta, Apache-2.0) as Hugging Face's ONNX export of it for
/// Transformers.js, pinned to one revision. Each half's weights are in a
/// data file beside it, which keeps the name the export gave it: the model
/// file finds its weights by that name.
pub const SAM21_LARGE: ModelFiles = ModelFiles {
    folder: "sam2.1-hiera-large",
    source: "https://huggingface.co/onnx-community/sam2.1-hiera-large-ONNX/resolve/f77aa0cb60f91ab60413af243026a393424ab069/onnx",
    files: &[
        ModelFile {
            name: "vision_encoder.onnx",
            remote: "vision_encoder.onnx",
            size: 1_350_487,
            sha256: "ad3a8161c6bd6d8beea811300c60e20d626035feaa3c19622ace27b22e25bec8",
        },
        ModelFile {
            name: "vision_encoder.onnx_data",
            remote: "vision_encoder.onnx_data",
            size: 888_587_456,
            sha256: "88c501a65b6aaeac99b65a275f3f559727404283930d107d499fda8714ba7e5a",
        },
        ModelFile {
            name: "prompt_encoder_mask_decoder.onnx",
            remote: "prompt_encoder_mask_decoder.onnx",
            size: 213_114,
            sha256: "a21b3b09f6e5f5838d630d92a150914ca58f8f58b603b8f53fc32b03da982203",
        },
        ModelFile {
            name: "prompt_encoder_mask_decoder.onnx_data",
            remote: "prompt_encoder_mask_decoder.onnx_data",
            size: 20_958_208,
            sha256: "bfdcd4f7ee04298a82fe1aaf1bd7b8edf544d36901e1a886f01892fb915bd63c",
        },
    ],
};

impl ObjectModel {
    pub fn files(self) -> &'static ModelFiles {
        match self {
            ObjectModel::MobileSam => &MOBILE_SAM,
            ObjectModel::Sam21Large => &SAM21_LARGE,
        }
    }
}

impl ModelFiles {
    /// The bytes to download, all told.
    pub fn total_size(&self) -> u64 {
        self.files.iter().map(|file| file.size).sum()
    }

    /// The folder the model is kept in, under `models`.
    pub fn folder(&self, models: &Path) -> PathBuf {
        models.join(self.folder)
    }

    /// Whether the model is downloaded into `folder`. A file is only ever put
    /// in place once its hash has been checked, so one of the right size is
    /// the right file.
    pub fn is_ready(&self, folder: &Path) -> bool {
        self.files.iter().all(|file| is_whole(&folder.join(file.name), file))
    }
}

/// Where the models are kept, under the app's local data.
pub fn models_folder(data: &Path) -> PathBuf {
    data.join("models")
}

fn is_whole(path: &Path, file: &ModelFile) -> bool {
    std::fs::metadata(path).map(|meta| meta.len() == file.size).unwrap_or(false)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Downloads whatever of `model` is not in `folder` yet, calling `progress`
/// with the bytes there so far and the bytes all told as it goes.
pub async fn download(model: &ModelFiles, folder: &Path, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    std::fs::create_dir_all(folder).map_err(|e| format!("Could not make a folder for the model: {e}"))?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // Between pieces of the file, not for the whole of it.
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Could not start the download: {e}"))?;
    let total = model.total_size();
    let mut done = 0;
    progress(done, total);

    for file in model.files {
        let path = folder.join(file.name);
        if is_whole(&path, file) {
            done += file.size;
            progress(done, total);
            continue;
        }
        // Downloaded beside it and moved into place once checked, so a
        // download cut short never leaves a file that looks whole.
        let part = folder.join(format!("{}.part", file.name));
        let url = format!("{}/{}", model.source, file.remote);
        let result = download_file(&client, &url, file, &part, |received| progress(done + received, total)).await;
        if let Err(error) = result {
            let _ = std::fs::remove_file(&part);
            return Err(error);
        }
        std::fs::rename(&part, &path).map_err(|e| format!("Could not keep the model: {e}"))?;
        done += file.size;
    }
    Ok(())
}

async fn download_file(
    client: &reqwest::Client,
    url: &str,
    file: &ModelFile,
    part: &Path,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let failed = |e: reqwest::Error| format!("Could not download the model: {e}");
    let mut response = client.get(url).send().await.map_err(failed)?;
    if !response.status().is_success() {
        return Err(format!("Could not download the model: the server answered {}.", response.status()));
    }
    let mut out = std::fs::File::create(part).map_err(|e| format!("Could not save the model: {e}"))?;
    let mut hasher = Sha256::new();
    let mut received = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        received += chunk.len() as u64;
        if received > file.size {
            return Err("The model download was larger than it should be. Try again later.".into());
        }
        hasher.update(&chunk);
        out.write_all(&chunk).map_err(|e| format!("Could not save the model: {e}"))?;
        progress(received);
    }
    out.flush().map_err(|e| format!("Could not save the model: {e}"))?;
    if received != file.size || hex(&hasher.finalize()) != file.sha256 {
        return Err("The model download was damaged. Try again.".into());
    }
    Ok(())
}

/// MobileSAM, loaded.
pub struct Sam {
    pub encoder: Model,
    pub decoder: Model,
}

/// Loads MobileSAM from `folder`, once: loading parses the whole of it.
pub fn load(folder: &Path) -> Result<Arc<Sam>, String> {
    static LOADED: Mutex<Option<(PathBuf, Arc<Sam>)>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, sam)) = loaded.as_ref() {
        if at == folder {
            return Ok(sam.clone());
        }
    }
    if !MOBILE_SAM.is_ready(folder) {
        return Err("Object select's model has not been downloaded yet.".into());
    }
    let open = |file: &ModelFile| {
        Model::load_file(folder.join(file.name)).map_err(|e| format!("Could not load object select's model: {e}"))
    };
    let sam = Arc::new(Sam { encoder: open(&MOBILE_SAM.files[0])?, decoder: open(&MOBILE_SAM.files[1])? });
    *loaded = Some((folder.to_path_buf(), sam.clone()));
    Ok(sam)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_are_written_as_lowercase_hex() {
        assert_eq!(hex(&[0x00, 0x0f, 0xa5, 0xff]), "000fa5ff");
        assert_eq!(hex(&Sha256::digest(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    /// Downloads a model for real, as the app does on first use.
    ///
    /// ```text
    /// PROXKIT_SAM_DOWNLOAD_TO  an empty folder to download into
    /// PROXKIT_SAM_MODEL        sam2 for SAM 2.1 Large; MobileSAM if not given
    ///
    /// cargo test --lib check_model_download -- --ignored --nocapture
    /// ```
    #[test]
    #[ignore]
    fn check_model_download() {
        let Ok(folder) = std::env::var("PROXKIT_SAM_DOWNLOAD_TO") else {
            println!("Set PROXKIT_SAM_DOWNLOAD_TO to check the download.");
            return;
        };
        let folder = PathBuf::from(folder);
        let sam2 = std::env::var("PROXKIT_SAM_MODEL").is_ok_and(|m| m == "sam2");
        let model = if sam2 { &SAM21_LARGE } else { &MOBILE_SAM };
        let started = std::time::Instant::now();
        let mut calls = 0;
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(download(model, &folder, |_, _| calls += 1));
        println!("{result:?} in {:?}, {calls} progress calls", started.elapsed());
        result.unwrap();
        assert!(model.is_ready(&folder));
        if sam2 {
            super::super::sam2::load(&folder).unwrap();
        } else {
            load(&folder).unwrap();
        }
    }

    #[test]
    fn is_ready_only_with_every_file_whole() {
        let dir = std::env::temp_dir().join(format!("proxkit-sam-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!MOBILE_SAM.is_ready(&dir));
        std::fs::write(dir.join(MOBILE_SAM.files[0].name), b"short").unwrap();
        assert!(!MOBILE_SAM.is_ready(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
