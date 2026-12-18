//! From a mask to the edges round it, as pen-tool paths: an area's rings.
//!
//! The mask comes as a field of values over the image - the decoder's logits,
//! or a wand selection blurred a little - and its edge is where the field
//! crosses a threshold, found between pixels by marching squares (the
//! `contour` crate, d3-contour's port). Specks and pinholes smaller than a
//! set size are taken out first, as Segment Anything's own post-processing
//! does. Each ring is then fitted with the fewest lines and curves within a
//! set distance, as traced text is.

use contour::ContourBuilder;

use crate::card_text::{components, fit_stroke, Bitmap, FitSettings, StrokePoint};

/// Settings for `outline`, in the field's pixels.
pub struct OutlineSettings {
    /// Pieces of the mask, and holes in it, smaller than this are dropped.
    pub min_area: usize,
    /// How far a ring's path may stray from the mask's edge.
    pub deviation: f32,
    /// Whether holes are kept, or filled in - the letters in a text box.
    pub holes: bool,
}

/// An edge turning at least this many degrees turns a corner there.
const CORNER_DEGREES: f32 = 40.0;
/// Edges straight for at least this many pixels are drawn as one line.
const MIN_STRAIGHT: f32 = 15.0;
/// How far the edge is simplified to look for its corners and straight runs.
const SIMPLIFY: f32 = 1.0;
/// How far along the edge its direction is judged over.
const REACH: f32 = 6.0;

/// The field with the mask's specks cleared and its pinholes filled: pieces
/// above `threshold`, and holes below it, of fewer than `min_area` pixels. A
/// hole open to the image's edge is not a hole.
fn tidy(field: &mut [f32], width: usize, height: usize, threshold: f32, min_area: usize) {
    let mut mask = Bitmap::new(width, height);
    for (i, &value) in field.iter().enumerate() {
        if value > threshold {
            mask.set(i % width, i / width, true);
        }
    }
    for speck in components(&mask, true).into_iter().filter(|c| c.pixels.len() < min_area) {
        for (x, y) in speck.pixels {
            field[y * width + x] = threshold - 1.0;
        }
    }
    for hole in components(&mask, false).into_iter().filter(|c| c.pixels.len() < min_area) {
        let open = hole.pixels.iter().any(|&(x, y)| x == 0 || y == 0 || x + 1 == width || y + 1 == height);
        if !open {
            for (x, y) in hole.pixels {
                field[y * width + x] = threshold + 1.0;
            }
        }
    }
}

fn area(ring: &[[f32; 2]]) -> f32 {
    let mut twice = 0.0;
    for (i, a) in ring.iter().enumerate() {
        let b = ring[(i + 1) % ring.len()];
        twice += a[0] * b[1] - b[0] * a[1];
    }
    (twice / 2.0).abs()
}

/// The rings round where `field` is above `threshold`, in its pixels - pixel
/// (x, y) covering x to x + 1 and y to y + 1 - each piece's outside, largest
/// first, followed by the holes in it.
fn rings(field: &[f32], width: usize, height: usize, threshold: f32, holes: bool) -> Result<Vec<Vec<[f32; 2]>>, String> {
    let values: Vec<f64> = field.iter().map(|&v| v as f64).collect();
    let contours = ContourBuilder::new(width, height, true)
        .contours(&values, &[threshold as f64])
        .map_err(|e| format!("Could not trace the selection's edge: {e}"))?;
    let ring = |line: &geo_types::LineString<f64>| -> Vec<[f32; 2]> {
        line.coords().map(|c| [c.x as f32, c.y as f32]).collect()
    };
    let mut pieces: Vec<(f32, Vec<Vec<[f32; 2]>>)> = Vec::new();
    for contour in &contours {
        for polygon in contour.geometry() {
            let outside = ring(polygon.exterior());
            let mut piece = vec![outside];
            if holes {
                piece.extend(polygon.interiors().iter().map(ring));
            }
            pieces.push((area(&piece[0]), piece));
        }
    }
    pieces.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(pieces.into_iter().flat_map(|(_, piece)| piece).collect())
}

fn midpoint(a: [f32; 2], b: [f32; 2]) -> [f32; 2] {
    [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]
}

/// A loop of two anchors - one smooth curve round - with a third added
/// halfway along its first stretch, which keeps its shape exactly (de
/// Casteljau's split), so every ring has the three points an area needs.
fn at_least_three(mut anchors: Vec<StrokePoint>) -> Vec<StrokePoint> {
    if anchors.len() != 2 {
        return anchors;
    }
    let (a, b) = (anchors[0], anchors[1]);
    let p0 = [a.x, a.y];
    let p3 = [b.x, b.y];
    let middle = match (a.handle_out, b.handle_in) {
        (None, None) => StrokePoint::corner((a.x + b.x) / 2.0, (a.y + b.y) / 2.0),
        (out, into) => {
            let p1 = out.unwrap_or(p0);
            let p2 = into.unwrap_or(p3);
            let (p01, p12, p23) = (midpoint(p0, p1), midpoint(p1, p2), midpoint(p2, p3));
            let (p012, p123) = (midpoint(p01, p12), midpoint(p12, p23));
            let m = midpoint(p012, p123);
            anchors[0].handle_out = out.map(|_| p01);
            anchors[1].handle_in = into.map(|_| p23);
            StrokePoint { x: m[0], y: m[1], handle_in: Some(p012), handle_out: Some(p123), smooth: true }
        }
    };
    anchors.insert(1, middle);
    anchors
}

/// Square corners shaved off by tracing - two straight edges meeting across a
/// short diagonal - are put back: the diagonal's two anchors become one at
/// the corner where the edges, carried on, meet.
///
/// Marching squares cuts the corner of every square of pixels it goes round,
/// so a box's corners come out a pixel short; on a card, whose text box and
/// frame are boxes, that would be every corner.
fn square_corners(mut anchors: Vec<StrokePoint>) -> Vec<StrokePoint> {
    let straight = |a: &StrokePoint, b: &StrokePoint| a.handle_out.is_none() && b.handle_in.is_none();
    let at = |p: &StrokePoint| [p.x, p.y];
    let mut i = 0;
    while anchors.len() > 3 && i < anchors.len() {
        let n = anchors.len();
        let (before, a, b, after) = (anchors[(i + n - 1) % n], anchors[i], anchors[(i + 1) % n], anchors[(i + 2) % n]);
        let short = (b.x - a.x).hypot(b.y - a.y) <= MAX_CHAMFER;
        let all_straight = straight(&before, &a) && straight(&a, &b) && straight(&b, &after);
        let corner = (short && all_straight)
            .then(|| crossing(at(&before), at(&a), at(&b), at(&after)))
            .flatten()
            .filter(|c| {
                let middle = midpoint(at(&a), at(&b));
                (c[0] - middle[0]).hypot(c[1] - middle[1]) <= MAX_CHAMFER
            });
        match corner {
            Some(c) => {
                anchors[i] = StrokePoint { handle_in: a.handle_in, ..StrokePoint::corner(c[0], c[1]) };
                anchors.remove((i + 1) % n);
                // Removing the first anchor shifts the one at `i` down.
                if (i + 1) % n == 0 {
                    i = i.saturating_sub(1);
                }
            }
            None => i += 1,
        }
    }
    anchors
}

/// A diagonal at most this long, in pixels, is a shaved corner.
const MAX_CHAMFER: f32 = 2.5;

/// Where the line through `a0` and `a1` crosses the one through `b0` and
/// `b1`, unless they run near enough parallel to have no corner between them.
fn crossing(a0: [f32; 2], a1: [f32; 2], b0: [f32; 2], b1: [f32; 2]) -> Option<[f32; 2]> {
    let (d1, d2) = ([a1[0] - a0[0], a1[1] - a0[1]], [b1[0] - b0[0], b1[1] - b0[1]]);
    let cross = d1[0] * d2[1] - d1[1] * d2[0];
    let lengths = d1[0].hypot(d1[1]) * d2[0].hypot(d2[1]);
    // Under about 25 degrees apart.
    if lengths == 0.0 || cross.abs() < 0.42 * lengths {
        return None;
    }
    let t = ((b0[0] - a0[0]) * d2[1] - (b0[1] - a0[1]) * d2[0]) / cross;
    Some([a0[0] + t * d1[0], a0[1] + t * d1[1]])
}

/// The rings round where `field` - `width` by `height` pixels - is above
/// `threshold`, as pen-tool paths in its pixels: each piece's outside,
/// largest first, then the holes in it.
pub fn outline(
    field: &[f32],
    width: usize,
    height: usize,
    threshold: f32,
    settings: &OutlineSettings,
) -> Result<Vec<Vec<StrokePoint>>, String> {
    let mut field = field.to_vec();
    tidy(&mut field, width, height, threshold, settings.min_area);
    let fit = FitSettings {
        tolerance: settings.deviation,
        corner: CORNER_DEGREES,
        min_straight: MIN_STRAIGHT,
        simplify: SIMPLIFY,
        reach: REACH,
    };
    Ok(rings(&field, width, height, threshold, settings.holes)?
        .into_iter()
        // A sliver the threshold cut off a speck's edge.
        .filter(|ring| area(ring) >= settings.min_area as f32 / 2.0)
        .map(|ring| at_least_three(square_corners(fit_stroke(&ring, true, &fit))))
        .filter(|anchors| anchors.len() >= 3)
        .collect())
}

/// A wand's selection as a field for `outline`: 1 in it and 0 out, softened
/// by averaging each pixel with its neighbours, so the edge runs through the
/// steps of the pixels rather than round each one. Its threshold is 0.5.
pub fn soften(mask: &Bitmap) -> Vec<f32> {
    let (width, height) = (mask.width, mask.height);
    let mut field = vec![0f32; width * height];
    for y in 0..height {
        for x in 0..width {
            let mut sum = 0.0;
            for dy in -1i64..=1 {
                for dx in -1i64..=1 {
                    // Off the image counts as the pixel at the edge, so a
                    // selection reaching the edge runs to it.
                    let sx = (x as i64 + dx).clamp(0, width as i64 - 1);
                    let sy = (y as i64 + dy).clamp(0, height as i64 - 1);
                    sum += mask.get(sx, sy) as u8 as f32;
                }
            }
            field[y * width + x] = sum / 9.0;
        }
    }
    field
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(width: usize, height: usize, inside: impl Fn(usize, usize) -> bool) -> Vec<f32> {
        (0..width * height).map(|i| if inside(i % width, i / width) { 1.0 } else { -1.0 }).collect()
    }

    fn bounds(ring: &[[f32; 2]]) -> [f32; 4] {
        ring.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |b, p| {
            [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])]
        })
    }

    #[test]
    fn rings_run_round_the_pixels_inside() {
        // Pixels 10 to 19 across and 5 to 14 down: the edge halfway between
        // them and their neighbours, at the pixels' middles.
        let square = field(30, 20, |x, y| (10..20).contains(&x) && (5..15).contains(&y));
        let found = rings(&square, 30, 20, 0.0, true).unwrap();
        assert_eq!(found.len(), 1);
        let [left, top, right, bottom] = bounds(&found[0]);
        assert!((left - 10.0).abs() < 0.01 && (right - 20.0).abs() < 0.01, "{left} {right}");
        assert!((top - 5.0).abs() < 0.01 && (bottom - 15.0).abs() < 0.01, "{top} {bottom}");
    }

    #[test]
    fn gives_each_piece_then_its_holes_largest_first() {
        let shapes = field(60, 30, |x, y| {
            let frame = (5..35).contains(&x) && (5..25).contains(&y) && !((12..28).contains(&x) && (10..20).contains(&y));
            let small = (45..55).contains(&x) && (10..20).contains(&y);
            frame || small
        });
        let found = rings(&shapes, 60, 30, 0.0, true).unwrap();
        let areas: Vec<f32> = found.iter().map(|r| area(r)).collect();
        assert_eq!(found.len(), 3);
        assert!((areas[0] - 600.0).abs() < 5.0, "{areas:?}");
        assert!((areas[1] - 160.0).abs() < 5.0, "{areas:?}");
        assert!((areas[2] - 100.0).abs() < 5.0, "{areas:?}");
        // Filled in, the frame's hole is gone.
        assert_eq!(rings(&shapes, 60, 30, 0.0, false).unwrap().len(), 2);
    }

    #[test]
    fn drops_specks_and_fills_pinholes() {
        let blotchy = field(60, 40, |x, y| {
            let body = (10..40).contains(&x) && (10..30).contains(&y) && !((20..22).contains(&x) && (20..22).contains(&y));
            let speck = (50..52).contains(&x) && (5..7).contains(&y);
            body || speck
        });
        let paths = outline(&blotchy, 60, 40, 0.0, &OutlineSettings { min_area: 10, deviation: 0.5, holes: true }).unwrap();
        assert_eq!(paths.len(), 1);
        // A rectangle: its four corners.
        assert_eq!(paths[0].len(), 4, "{:?}", paths[0]);
        assert!(paths[0].iter().all(|p| p.handle_in.is_none() && p.handle_out.is_none()));
    }

    #[test]
    fn keeps_a_hole_open_to_the_edge_as_part_of_the_outside() {
        let notched = field(40, 40, |x, y| (5..35).contains(&y) && !(x < 3 && (18..20).contains(&y)));
        let paths = outline(&notched, 40, 40, 0.0, &OutlineSettings { min_area: 10, deviation: 0.5, holes: true }).unwrap();
        assert_eq!(paths.len(), 1);
    }

    #[test]
    fn fits_a_round_blob_with_a_few_curves() {
        let disc = field(80, 80, |x, y| {
            let (dx, dy) = (x as f32 + 0.5 - 40.0, y as f32 + 0.5 - 40.0);
            dx * dx + dy * dy <= 30.0 * 30.0
        });
        let paths = outline(&soften_field(&disc), 80, 80, 0.5, &OutlineSettings { min_area: 10, deviation: 0.5, holes: true }).unwrap();
        assert_eq!(paths.len(), 1);
        let anchors = &paths[0];
        assert!((3..=8).contains(&anchors.len()), "{}", anchors.len());
        assert!(anchors.iter().all(|p| p.smooth));
        for p in anchors {
            let r = (p.x - 40.0).hypot(p.y - 40.0);
            assert!((r - 30.0).abs() < 1.0, "{r}");
        }
    }

    #[test]
    fn splits_a_two_anchor_loop_without_changing_its_shape() {
        // A circle of radius 10 as two half-circle curves.
        let k = 0.5523 * 10.0 * 2.0 / 1.0;
        let two = vec![
            StrokePoint { x: 0.0, y: 10.0, handle_in: Some([k, 10.0]), handle_out: Some([-k, 10.0]), smooth: true },
            StrokePoint { x: 0.0, y: -10.0, handle_in: Some([-k, -10.0]), handle_out: Some([k, -10.0]), smooth: true },
        ];
        let three = at_least_three(two.clone());
        assert_eq!(three.len(), 3);
        // The new point is on the old curve, halfway: its leftmost point.
        assert!((three[1].x + 0.75 * k).abs() < 1e-4 && three[1].y.abs() < 1e-4, "{:?}", three[1]);
        // The ends keep their places, their handles shortened to the halves.
        assert_eq!((three[0].x, three[0].y, three[0].handle_in), (two[0].x, two[0].y, two[0].handle_in));
        assert_eq!(three[0].handle_out, Some([-k / 2.0, 10.0]));
        assert_eq!(three[2].handle_in, Some([-k / 2.0, -10.0]));
        assert_eq!(three[2].handle_out, two[1].handle_out);
    }

    #[test]
    fn puts_back_square_corners_shaved_by_tracing() {
        let shaved: Vec<StrokePoint> = [[1.0, 0.0], [10.0, 0.0], [11.0, 1.0], [11.0, 10.0], [0.0, 10.0], [0.0, 1.0]]
            .iter()
            .map(|p| StrokePoint::corner(p[0], p[1]))
            .collect();
        let square = square_corners(shaved);
        let points: Vec<[f32; 2]> = square.iter().map(|p| [p.x, p.y]).collect();
        assert_eq!(points, vec![[11.0, 0.0], [11.0, 10.0], [0.0, 10.0], [0.0, 0.0]]);
    }

    #[test]
    fn leaves_long_diagonals_and_curves_alone() {
        let octagon: Vec<StrokePoint> = [[5.0, 0.0], [10.0, 0.0], [15.0, 5.0], [15.0, 10.0], [10.0, 15.0], [5.0, 15.0], [0.0, 10.0], [0.0, 5.0]]
            .iter()
            .map(|p| StrokePoint::corner(p[0], p[1]))
            .collect();
        assert_eq!(square_corners(octagon.clone()), octagon);
        let mut curved = vec![StrokePoint::corner(1.0, 0.0), StrokePoint::corner(10.0, 0.0), StrokePoint::corner(11.0, 1.0), StrokePoint::corner(11.0, 10.0)];
        curved[1].handle_out = Some([10.5, 0.2]);
        assert_eq!(square_corners(curved.clone()), curved);
    }

    fn soften_field(f: &[f32]) -> Vec<f32> {
        let size = (f.len() as f32).sqrt() as usize;
        let mut mask = Bitmap::new(size, size);
        for (i, &v) in f.iter().enumerate() {
            mask.set(i % size, i / size, v > 0.0);
        }
        soften(&mask)
    }

    #[test]
    fn softens_a_mask_to_a_field_crossing_a_half_at_its_edge() {
        let mut mask = Bitmap::new(10, 10);
        for y in 0..10 {
            for x in 0..5 {
                mask.set(x, y, true);
            }
        }
        let field = soften(&mask);
        assert_eq!(field[5 * 10 + 2], 1.0);
        assert!((field[5 * 10 + 4] - 2.0 / 3.0).abs() < 1e-6);
        assert!((field[5 * 10 + 5] - 1.0 / 3.0).abs() < 1e-6);
        // Running to the image's edge, it stays whole there.
        assert_eq!(field[0], 1.0);
    }
}
