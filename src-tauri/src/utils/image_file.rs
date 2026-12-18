//! Opening a card image the user chose.

use std::path::Path;

use image::RgbImage;

/// The image at `path`, whatever its extension says, with an error naming the
/// file if it cannot be read.
pub fn open_image(path: &str) -> Result<RgbImage, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_a_missing_image_names_it() {
        let error = open_image("C:/nowhere/at/all/card.png").unwrap_err();
        assert!(error.contains("card.png"), "{error}");
    }
}
