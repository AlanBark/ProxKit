//! MobileSAM's model files: where they come from, where they are kept, and
//! loading them.
//!
//! About 45 MB, so they are not built into the app as the text model is: that
//! would triple the installer, and every update downloads the whole
//! installer. They are downloaded the first time object select is used, from
//! a fixed revision, checked against the hashes here, and kept.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rten::Model;
use sha2::{Digest, Sha256};

/// MobileSAM (Chaoning Zhang et al., Apache-2.0) exported to ONNX by Acly,
/// pinned to one revision so the files never change under the hashes.
const SOURCE: &str = "https://huggingface.co/Acly/MobileSAM/resolve/0d3b403339b4674a82493d5e97964dd78089ddc8";

/// One of the model's files.
pub struct ModelFile {
    /// What it is kept as.
    pub name: &'static str,
    /// What it is called at `SOURCE`.
    remote: &'static str,
    size: u64,
    sha256: &'static str,
}

/// The image encoder, which reads the whole image once, and the mask
/// decoder, which turns clicks into masks against what the encoder made.
pub const FILES: [ModelFile; 2] = [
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
];

/// The bytes to download, all told.
pub fn total_size() -> u64 {
    FILES.iter().map(|file| file.size).sum()
}

/// The folder the model is kept in, under the app's local data.
pub fn folder(data: &Path) -> PathBuf {
    data.join("models").join("mobilesam")
}

fn is_whole(path: &Path, file: &ModelFile) -> bool {
    std::fs::metadata(path).map(|meta| meta.len() == file.size).unwrap_or(false)
}

/// Whether the model is downloaded. A file is only ever put in place once
/// its hash has been checked, so one of the right size is the right file.
pub fn is_ready(folder: &Path) -> bool {
    FILES.iter().all(|file| is_whole(&folder.join(file.name), file))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Downloads whatever of the model is not here yet, calling `progress` with
/// the bytes there so far and the bytes all told as it goes.
pub async fn download(folder: &Path, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    std::fs::create_dir_all(folder).map_err(|e| format!("Could not make a folder for the model: {e}"))?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // Between pieces of the file, not for the whole of it.
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Could not start the download: {e}"))?;
    let total = total_size();
    let mut done = 0;
    progress(done, total);

    for file in &FILES {
        let path = folder.join(file.name);
        if is_whole(&path, file) {
            done += file.size;
            progress(done, total);
            continue;
        }
        // Downloaded beside it and moved into place once checked, so a
        // download cut short never leaves a file that looks whole.
        let part = folder.join(format!("{}.part", file.name));
        let result = download_file(&client, file, &part, |received| progress(done + received, total)).await;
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
    file: &ModelFile,
    part: &Path,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let failed = |e: reqwest::Error| format!("Could not download the model: {e}");
    let mut response = client.get(format!("{SOURCE}/{}", file.remote)).send().await.map_err(failed)?;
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

/// The model, loaded.
pub struct Sam {
    pub encoder: Model,
    pub decoder: Model,
}

/// Loads the model from `folder`, once: loading parses the whole of it.
pub fn load(folder: &Path) -> Result<Arc<Sam>, String> {
    static LOADED: Mutex<Option<(PathBuf, Arc<Sam>)>> = Mutex::new(None);
    let mut loaded = LOADED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, sam)) = loaded.as_ref() {
        if at == folder {
            return Ok(sam.clone());
        }
    }
    if !is_ready(folder) {
        return Err("Object select's model has not been downloaded yet.".into());
    }
    let open = |file: &ModelFile| {
        Model::load_file(folder.join(file.name)).map_err(|e| format!("Could not load object select's model: {e}"))
    };
    let sam = Arc::new(Sam { encoder: open(&FILES[0])?, decoder: open(&FILES[1])? });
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

    /// Downloads the model for real, as the app does on first use.
    ///
    /// ```text
    /// PROXKIT_SAM_DOWNLOAD_TO  an empty folder to download into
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
        let started = std::time::Instant::now();
        let mut calls = 0;
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(download(&folder, |_, _| calls += 1));
        println!("{result:?} in {:?}, {calls} progress calls", started.elapsed());
        result.unwrap();
        assert!(is_ready(&folder));
        load(&folder).unwrap();
    }

    #[test]
    fn is_ready_only_with_every_file_whole() {
        let dir = std::env::temp_dir().join(format!("proxkit-sam-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!is_ready(&dir));
        std::fs::write(dir.join(FILES[0].name), b"short").unwrap();
        assert!(!is_ready(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
