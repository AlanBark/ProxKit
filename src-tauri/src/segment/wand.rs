//! The magic wand: the pixels near enough in colour to the one clicked, as
//! Photoshop's has it.

use image::RgbImage;

use crate::card_text::Bitmap;

/// A click of the wand, as fractions of the image's width and height: what it
/// picks is added to the selection, or cut out of it.
#[derive(Clone, Copy, Debug)]
pub struct Seed {
    pub x: f32,
    pub y: f32,
    pub subtract: bool,
}

/// The colour clicked: the average of the 3 by 3 pixels round it, so one
/// stray pixel in the paint does not decide it.
fn sample(image: &RgbImage, x: u32, y: u32) -> [f32; 3] {
    let (mut sum, mut count) = ([0f32; 3], 0f32);
    for dy in -1i64..=1 {
        for dx in -1i64..=1 {
            let (px, py) = (x as i64 + dx, y as i64 + dy);
            if px < 0 || py < 0 || px >= image.width() as i64 || py >= image.height() as i64 {
                continue;
            }
            let p = image.get_pixel(px as u32, py as u32).0;
            for c in 0..3 {
                sum[c] += p[c] as f32;
            }
            count += 1.0;
        }
    }
    sum.map(|s| s / count)
}

/// The pixels within `tolerance` of the colour at (`x`, `y`) in every
/// channel, out from it through neighbours edge to edge if `contiguous`, else
/// anywhere. None for a click off the image.
pub fn pick(image: &RgbImage, x: f32, y: f32, tolerance: f32, contiguous: bool) -> Option<Bitmap> {
    let (width, height) = (image.width() as usize, image.height() as usize);
    if !(x >= 0.0 && y >= 0.0 && (x as usize) < width && (y as usize) < height) {
        return None;
    }
    let (x, y) = (x as usize, y as usize);
    let colour = sample(image, x as u32, y as u32);
    let close = |px: usize, py: usize| {
        let p = image.get_pixel(px as u32, py as u32).0;
        (0..3).all(|c| (p[c] as f32 - colour[c]).abs() <= tolerance)
    };
    let mut picked = Bitmap::new(width, height);
    if !contiguous {
        for py in 0..height {
            for px in 0..width {
                if close(px, py) {
                    picked.set(px, py, true);
                }
            }
        }
        return Some(picked);
    }
    // The clicked pixel always counts, whatever its neighbours averaged to.
    let mut stack = vec![(x, y)];
    picked.set(x, y, true);
    while let Some((px, py)) = stack.pop() {
        let neighbours = [(px.wrapping_sub(1), py), (px + 1, py), (px, py.wrapping_sub(1)), (px, py + 1)];
        for (nx, ny) in neighbours {
            if nx < width && ny < height && !picked.get(nx as i64, ny as i64) && close(nx, ny) {
                picked.set(nx, ny, true);
                stack.push((nx, ny));
            }
        }
    }
    Some(picked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    /// Two red squares on white, one at each end, and a blue one in the middle.
    fn picture() -> RgbImage {
        RgbImage::from_fn(30, 10, |x, y| {
            let inside = (2..8).contains(&y);
            if inside && ((2..8).contains(&x) || (22..28).contains(&x)) {
                Rgb([200, 20, 20])
            } else if inside && (12..18).contains(&x) {
                Rgb([20, 20, 200])
            } else {
                Rgb([250, 250, 250])
            }
        })
    }

    fn count(bitmap: &Bitmap) -> usize {
        bitmap.ink().count()
    }

    #[test]
    fn picks_the_touching_pixels_of_the_colour_clicked() {
        let picked = pick(&picture(), 4.0, 4.0, 32.0, true).unwrap();
        assert_eq!(count(&picked), 36);
        assert!(picked.get(2, 2) && !picked.get(24, 4));
    }

    #[test]
    fn picks_the_colour_anywhere_when_not_contiguous() {
        let picked = pick(&picture(), 4.0, 4.0, 32.0, false).unwrap();
        assert_eq!(count(&picked), 72);
    }

    #[test]
    fn a_wider_tolerance_takes_in_nearer_colours() {
        let picked = pick(&picture(), 0.0, 0.0, 255.0, true).unwrap();
        assert_eq!(count(&picked), 300);
    }

    #[test]
    fn ignores_clicks_off_the_image() {
        assert!(pick(&picture(), -1.0, 4.0, 32.0, true).is_none());
        assert!(pick(&picture(), 4.0, 40.0, 32.0, true).is_none());
    }
}
