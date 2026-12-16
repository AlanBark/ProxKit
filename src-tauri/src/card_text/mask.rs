//! Picking out a word's letters from the card image as a black-and-white mask.

use image::RgbImage;

use super::detect::Corners;
use super::settings::Settings;

/// A black-and-white image: true where there is ink.
#[derive(Clone, Debug, PartialEq)]
pub struct Bitmap {
    pub width: usize,
    pub height: usize,
    pixels: Vec<bool>,
}

impl Bitmap {
    pub fn new(width: usize, height: usize) -> Bitmap {
        Bitmap { width, height, pixels: vec![false; width * height] }
    }

    /// Off the edge counts as empty, so neighbour checks need no bounds tests.
    pub fn get(&self, x: i64, y: i64) -> bool {
        x >= 0
            && y >= 0
            && (x as usize) < self.width
            && (y as usize) < self.height
            && self.pixels[y as usize * self.width + x as usize]
    }

    pub fn set(&mut self, x: usize, y: usize, ink: bool) {
        self.pixels[y * self.width + x] = ink;
    }

    pub fn ink(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        self.pixels
            .iter()
            .enumerate()
            .filter(|(_, &ink)| ink)
            .map(|(i, _)| (i % self.width, i / self.width))
    }

    /// Rows of text, `#` for ink.
    #[cfg(test)]
    pub fn from_rows(rows: &[&str]) -> Bitmap {
        let mut bitmap = Bitmap::new(rows[0].len(), rows.len());
        for (y, row) in rows.iter().enumerate() {
            for (x, c) in row.chars().enumerate() {
                bitmap.set(x, y, c == '#');
            }
        }
        bitmap
    }
}

/// The grey level that best splits `levels` into dark and light (Otsu's
/// method). Levels at or below it are the dark group.
pub fn otsu_threshold(levels: impl Iterator<Item = u8>) -> u8 {
    let mut histogram = [0u64; 256];
    for level in levels {
        histogram[level as usize] += 1;
    }
    let total: u64 = histogram.iter().sum();
    if total == 0 {
        return 127;
    }
    let sum_all: f64 = histogram.iter().enumerate().map(|(i, &n)| i as f64 * n as f64).sum();

    let (mut dark_count, mut dark_sum) = (0f64, 0f64);
    let (mut best, mut first, mut last) = (-1f64, 127usize, 127usize);
    for (level, &count) in histogram.iter().enumerate() {
        dark_count += count as f64;
        dark_sum += level as f64 * count as f64;
        let light_count = total as f64 - dark_count;
        if dark_count == 0.0 {
            continue;
        }
        if light_count == 0.0 {
            break;
        }
        let gap = dark_sum / dark_count - (sum_all - dark_sum) / light_count;
        let between = dark_count * light_count * gap * gap;
        if between > best * (1.0 + 1e-9) {
            best = between;
            first = level;
            last = level;
        } else if between >= best * (1.0 - 1e-9) {
            last = level;
        }
    }
    // Levels no pixel has split the groups equally well; the middle of them is
    // halfway between the groups, where a stroke's edge is.
    ((first + last) / 2) as u8
}

/// One connected patch of same-valued pixels.
pub struct Component {
    pub pixels: Vec<(usize, usize)>,
}

impl Component {
    pub fn centre(&self) -> [f32; 2] {
        let n = self.pixels.len() as f32;
        let (sx, sy) = self.pixels.iter().fold((0f32, 0f32), |(sx, sy), &(x, y)| (sx + x as f32, sy + y as f32));
        [sx / n + 0.5, sy / n + 0.5]
    }
}

/// The connected patches of pixels equal to `ink`. Ink joins across corners
/// (8-connected); background only edge to edge (4-connected), so a letter
/// drawn with a diagonal never leaks its inside out through the corner.
pub fn components(bitmap: &Bitmap, ink: bool) -> Vec<Component> {
    let mut seen = vec![false; bitmap.width * bitmap.height];
    let mut found = Vec::new();
    let steps: &[(i64, i64)] = if ink {
        &[(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]
    } else {
        &[(1, 0), (-1, 0), (0, 1), (0, -1)]
    };
    let matches = |x: i64, y: i64| {
        x >= 0 && y >= 0 && (x as usize) < bitmap.width && (y as usize) < bitmap.height && bitmap.get(x, y) == ink
    };

    for start in 0..seen.len() {
        let (sx, sy) = ((start % bitmap.width) as i64, (start / bitmap.width) as i64);
        if seen[start] || !matches(sx, sy) {
            continue;
        }
        seen[start] = true;
        let mut pixels = Vec::new();
        let mut stack = vec![(sx, sy)];
        while let Some((x, y)) = stack.pop() {
            pixels.push((x as usize, y as usize));
            for &(dx, dy) in steps {
                let (nx, ny) = (x + dx, y + dy);
                if matches(nx, ny) {
                    let index = ny as usize * bitmap.width + nx as usize;
                    if !seen[index] {
                        seen[index] = true;
                        stack.push((nx, ny));
                    }
                }
            }
        }
        found.push(Component { pixels });
    }
    found
}

/// A word's box from the detector, measured along and across the text.
#[derive(Clone, Copy, Debug)]
pub struct WordBox {
    pub centre: [f32; 2],
    /// Unit vector along the line of text, left to right.
    pub along: [f32; 2],
    /// Unit vector across it, top to bottom.
    pub across: [f32; 2],
    pub half_width: f32,
    pub half_height: f32,
}

impl WordBox {
    pub fn from_corners(corners: &Corners) -> WordBox {
        let centre = [
            corners.iter().map(|c| c[0]).sum::<f32>() / 4.0,
            corners.iter().map(|c| c[1]).sum::<f32>() / 4.0,
        ];
        let side = |a: usize, b: usize| [corners[b][0] - corners[a][0], corners[b][1] - corners[a][1]];
        let (first, second) = (side(0, 1), side(1, 2));
        // Text on a card runs roughly level, so the flatter side runs along it.
        let (along_side, across_side) = if first[0].abs() >= second[0].abs() { (first, second) } else { (second, first) };
        let length = |v: [f32; 2]| v[0].hypot(v[1]);
        let along_length = length(along_side).max(f32::EPSILON);
        let mut along = [along_side[0] / along_length, along_side[1] / along_length];
        if along[0] < 0.0 {
            along = [-along[0], -along[1]];
        }
        WordBox {
            centre,
            along,
            across: [-along[1], along[0]],
            half_width: along_length / 2.0,
            half_height: length(across_side) / 2.0,
        }
    }

    /// Height of the text, ascenders and descenders included.
    pub fn text_height(&self) -> f32 {
        2.0 * self.half_height
    }

    /// Where `point` is relative to the centre: along the text, then across it.
    pub fn local(&self, point: [f32; 2]) -> [f32; 2] {
        let d = [point[0] - self.centre[0], point[1] - self.centre[1]];
        [d[0] * self.along[0] + d[1] * self.along[1], d[0] * self.across[0] + d[1] * self.across[1]]
    }

    /// Whether `point` is inside the box grown by `grow` on every side.
    pub fn contains(&self, point: [f32; 2], grow: f32) -> bool {
        self.contains_grown(point, grow, grow)
    }

    /// Whether `point` is inside the box grown by `along` at its ends and
    /// `across` above and below.
    pub fn contains_grown(&self, point: [f32; 2], along: f32, across: f32) -> bool {
        let [u, v] = self.local(point);
        u.abs() <= self.half_width + along && v.abs() <= self.half_height + across
    }

    /// The corners of the box grown by `grow`, going round it.
    pub fn outline(&self, grow: f32) -> [[f32; 2]; 4] {
        let (w, h) = (self.half_width + grow, self.half_height + grow);
        [(-w, -h), (w, -h), (w, h), (-w, h)].map(|(u, v)| {
            [
                self.centre[0] + u * self.along[0] + v * self.across[0],
                self.centre[1] + u * self.along[1] + v * self.across[1],
            ]
        })
    }
}

/// A word's letters, cut out of the card image.
pub struct WordMask {
    pub ink: Bitmap,
    /// Everything on the ink side of the split, before the patches that are
    /// not the word's letters were dropped - for the sample card check to
    /// show what went wrong.
    #[cfg_attr(not(test), allow(dead_code))]
    pub candidates: Bitmap,
    /// Where the bitmap's top-left corner is in the card image.
    pub origin: [f32; 2],
    /// Bitmap pixels to an image pixel. Small text is cut out enlarged, so
    /// its centre lines can be found more finely than the image's pixels.
    pub scale: f32,
    /// Typical width of the letters' strokes, in bitmap pixels.
    pub stroke_width: f32,
}

impl WordMask {
    /// Where a point in the bitmap is in the card image.
    pub fn to_image(&self, x: f32, y: f32) -> [f32; 2] {
        [self.origin[0] + x / self.scale, self.origin[1] + y / self.scale]
    }
}

fn luma(pixel: &image::Rgb<u8>) -> u8 {
    let [r, g, b] = pixel.0;
    ((299 * r as u32 + 587 * g as u32 + 114 * b as u32) / 1000) as u8
}

fn median(levels: &mut [u8]) -> Option<u8> {
    if levels.is_empty() {
        return None;
    }
    let middle = levels.len() / 2;
    Some(*levels.select_nth_unstable(middle).1)
}

/// Whether the letters are darker than `background`: they are on whichever
/// side of it differs from it most, counting both how far and how much. White
/// text with a thin black shadow is the white, not the shadow.
fn darker_than(inside: &[u8], background: u8) -> bool {
    let (mut darker, mut lighter) = (0u64, 0u64);
    for &level in inside {
        if level < background {
            darker += (background - level) as u64;
        } else {
            lighter += (level - background) as u64;
        }
    }
    darker >= lighter
}

/// Whether the letters are darker than the background, and the grey level
/// between the two.
///
/// The background's level is read two ways: the middle level inside the box,
/// and the middle level of `around`, a ring just outside it. Each is fooled
/// somewhere, but rarely both at once:
///
/// - inside, where a symbol, a bullet or bold letters fill most of a tight
///   box, so the middle level is ink;
/// - around, where a word's box reaches the edge of its name bar, so the ring
///   is mostly frame.
///
/// When they disagree on which way round the letters are, a `wide` box - a
/// word, which letters cannot fill - goes by inside, and a short one - a
/// symbol, a bullet, a short word - by around.
///
/// The split is then looked for between the background and the letters' side
/// only, so a shadow on the other side cannot pull it the wrong way.
fn ink_level(inside: &[u8], around: &mut [u8], spread: u8, wide: bool) -> (bool, u8) {
    let within = median(&mut inside.to_vec()).unwrap_or(127);
    let outside = median(around).unwrap_or(within);
    let (by_within, by_outside) = (darker_than(inside, within), darker_than(inside, outside));
    let dark_text = if by_within == by_outside || wide { by_within } else { by_outside };
    let background = if dark_text == by_within { within } else { outside };
    // A little either side of the background level, so its own spread is counted.
    let side = inside.iter().copied().filter(|&level| {
        if dark_text {
            level <= background.saturating_add(spread)
        } else {
            level >= background.saturating_sub(spread)
        }
    });
    (dark_text, otsu_threshold(side))
}

/// Picks out the letters of the word in `corners`.
///
/// See `ink_level` for telling letters from background, which works for dark
/// text on a light box and light text on a dark one alike. A patch of ink
/// belongs to the word when its middle is inside the box - letters the box
/// clips stay whole, and the edges of neighbouring words stay out - unless it
/// runs off into the margin, as frame lines and artwork do.
///
/// The margin is measured from `typical_height` - the card's usual text
/// height - when the box is shorter, so a dash or a bullet, whose box can be
/// smaller than the mark itself, is not mistaken for a line running off.
/// Every box gets some slack round it for where a mark's middle is - more
/// for such a box.
///
/// With `enlarge`, letters whose strokes are thinner than
/// `settings.target_stroke` are cut out again at a larger scale, the image
/// read between its pixels, so their centre lines come out finer.
pub fn word_mask(
    image: &RgbImage,
    corners: &Corners,
    settings: &Settings,
    typical_height: f32,
    enlarge: bool,
) -> Option<WordMask> {
    let plain = cut_out(image, corners, settings, typical_height, 1.0, None)?;
    if !enlarge || plain.mask.stroke_width <= 0.0 {
        return Some(plain.mask);
    }
    let scale = (settings.target_stroke / plain.mask.stroke_width).clamp(1.0, 4.0);
    if scale < 1.25 {
        return Some(plain.mask);
    }
    cut_out(image, corners, settings, typical_height, scale, Some(plain.split)).map(|cut| cut.mask)
}

struct CutOut {
    mask: WordMask,
    /// Whether the letters are dark, and the grey level splitting them from the background.
    split: (bool, u8),
}

fn cut_out(
    image: &RgbImage,
    corners: &Corners,
    settings: &Settings,
    typical_height: f32,
    scale: f32,
    split: Option<(bool, u8)>,
) -> Option<CutOut> {
    let word = WordBox::from_corners(corners);
    let height = word.text_height();
    if height < 4.0 || word.half_width < 1.0 {
        return None;
    }
    let reference = height.max(typical_height);
    let margin = settings.margin * reference;
    // A mark's middle may be a little outside its box: the dot of an i sits
    // at the very top of a line's box, and a box much smaller than the card's
    // text - a dash, a bullet - may sit a little off its mark. Only above and
    // below for a line's dots, so the next region along keeps its own letters.
    let small_box = 0.25 * (reference - height);
    let (slack_along, slack_across) = (small_box, small_box + 0.15 * height);

    let outline = word.outline(margin);
    let clamp_x = |v: f32| (v.max(0.0) as usize).min(image.width() as usize);
    let clamp_y = |v: f32| (v.max(0.0) as usize).min(image.height() as usize);
    let left = clamp_x(outline.iter().map(|p| p[0]).fold(f32::MAX, f32::min).floor());
    let right = clamp_x(outline.iter().map(|p| p[0]).fold(f32::MIN, f32::max).ceil());
    let top = clamp_y(outline.iter().map(|p| p[1]).fold(f32::MAX, f32::min).floor());
    let bottom = clamp_y(outline.iter().map(|p| p[1]).fold(f32::MIN, f32::max).ceil());
    if right <= left || bottom <= top {
        return None;
    }
    let (columns, rows) = (right - left, bottom - top);
    let level = |x: usize, y: usize| luma(image.get_pixel((left + x) as u32, (top + y) as u32));
    let pixel_centre = |x: usize, y: usize| [(left + x) as f32 + 0.5, (top + y) as f32 + 0.5];

    let (dark_text, threshold) = split.unwrap_or_else(|| {
        let pixels = || (0..rows).flat_map(|y| (0..columns).map(move |x| (x, y)));
        let inside: Vec<u8> = pixels()
            .filter(|&(x, y)| word.contains(pixel_centre(x, y), 0.0))
            .map(|(x, y)| level(x, y))
            .collect();
        // Clear of the box by a little, for the letters' anti-aliased edges.
        let clearance = (0.1 * height).max(1.0);
        let ring = (settings.ring * height).max(clearance + 2.0);
        let mut around: Vec<u8> = pixels()
            .filter(|&(x, y)| {
                let centre = pixel_centre(x, y);
                !word.contains(centre, clearance) && word.contains(centre, ring)
            })
            .map(|(x, y)| level(x, y))
            .collect();
        let wide = word.half_width > 2.0 * word.half_height;
        ink_level(&inside, &mut around, settings.background_spread, wide)
    });

    // The grey level at a point in the image, read between pixel centres.
    let level_at = |[x, y]: [f32; 2]| -> f32 {
        let fx = (x - 0.5 - left as f32).clamp(0.0, (columns - 1) as f32);
        let fy = (y - 0.5 - top as f32).clamp(0.0, (rows - 1) as f32);
        let (x0, y0) = (fx.floor() as usize, fy.floor() as usize);
        let (x1, y1) = ((x0 + 1).min(columns - 1), (y0 + 1).min(rows - 1));
        let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
        let row = |y: usize| level(x0, y) as f32 * (1.0 - tx) + level(x1, y) as f32 * tx;
        row(y0) * (1.0 - ty) + row(y1) * ty
    };

    let width = ((columns as f32) * scale).round().max(1.0) as usize;
    let height_px = ((rows as f32) * scale).round().max(1.0) as usize;
    let centre_of = |x: usize, y: usize| [left as f32 + (x as f32 + 0.5) / scale, top as f32 + (y as f32 + 0.5) / scale];
    let mut candidates = Bitmap::new(width, height_px);
    for y in 0..height_px {
        for x in 0..width {
            let centre = centre_of(x, y);
            if word.contains(centre, margin) && (level_at(centre) <= threshold as f32) == dark_text {
                candidates.set(x, y, true);
            }
        }
    }

    // Too small to be a full stop at this size: specks of texture or JPEG noise.
    let area = scale * scale;
    let min_area = ((settings.min_ink * height * height).max(4.0) * area) as usize;
    let mut ink = Bitmap::new(width, height_px);
    for patch in components(&candidates, true) {
        let [cx, cy] = patch.centre();
        let middle = [left as f32 + cx / scale, top as f32 + cy / scale];
        let reaches_margin = patch
            .pixels
            .iter()
            .any(|&(x, y)| !word.contains(centre_of(x, y), margin - 1.5));
        if patch.pixels.len() >= min_area && !reaches_margin && word.contains_grown(middle, slack_along, slack_across) {
            for &(x, y) in &patch.pixels {
                ink.set(x, y, true);
            }
        }
    }

    // Fill pinholes, which would otherwise thin into tiny loops.
    let max_hole = ((settings.max_hole * height * height).max(2.0) * area) as usize;
    for hole in components(&ink, false) {
        let open = hole.pixels.iter().any(|&(x, y)| x == 0 || y == 0 || x + 1 == width || y + 1 == height_px);
        if !open && hole.pixels.len() <= max_hole {
            for &(x, y) in &hole.pixels {
                ink.set(x, y, true);
            }
        }
    }

    let stroke_width = stroke_width(&ink);
    Some(CutOut {
        mask: WordMask { ink, candidates, origin: [left as f32, top as f32], scale, stroke_width },
        split: (dark_text, threshold),
    })
}

/// The usual width of the strokes: a stroke's area is about its length times
/// its width and its edge about twice its length, so width = 2 x area / edge.
pub fn stroke_width(ink: &Bitmap) -> f32 {
    let (mut area, mut edge) = (0usize, 0usize);
    for (x, y) in ink.ink() {
        area += 1;
        let (x, y) = (x as i64, y as i64);
        if !ink.get(x + 1, y) || !ink.get(x - 1, y) || !ink.get(x, y + 1) || !ink.get(x, y - 1) {
            edge += 1;
        }
    }
    if edge == 0 {
        1.0
    } else {
        (2.0 * area as f32 / edge as f32).max(1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn otsu_splits_two_groups_of_grey_between_them() {
        let levels = [20u8; 50].into_iter().chain([30u8; 50]).chain([200u8; 80]).chain([220u8; 20]);
        let threshold = otsu_threshold(levels);
        assert!((30..200).contains(&threshold), "{threshold}");
    }

    #[test]
    fn otsu_splits_two_clean_levels_halfway_between_them() {
        let levels = [20u8; 60].into_iter().chain([230u8; 140]);
        assert_eq!(otsu_threshold(levels), 124);
    }

    #[test]
    fn components_join_ink_across_corners_but_background_only_edge_to_edge() {
        let bitmap = Bitmap::from_rows(&[
            "#....",
            ".#...",
            "..#.#",
            "....#",
        ]);
        let ink = components(&bitmap, true);
        assert_eq!(ink.len(), 2);
        assert_eq!(ink.iter().map(|c| c.pixels.len()).max(), Some(3));

        // The diagonal cuts the background in two.
        let background = components(&Bitmap::from_rows(&["#..", ".#.", "..#"]), false);
        assert_eq!(background.len(), 2);
    }

    #[test]
    fn a_word_box_measures_along_and_across_the_text_whichever_corner_it_starts_at() {
        let level = WordBox::from_corners(&[[10.0, 20.0], [50.0, 20.0], [50.0, 30.0], [10.0, 30.0]]);
        assert_eq!(level.centre, [30.0, 25.0]);
        assert_eq!((level.half_width, level.half_height), (20.0, 5.0));
        assert!(level.contains([49.0, 29.0], 0.0));
        assert!(!level.contains([52.0, 25.0], 0.0));
        assert!(level.contains([52.0, 25.0], 3.0));

        let rotated = WordBox::from_corners(&[[50.0, 20.0], [50.0, 30.0], [10.0, 30.0], [10.0, 20.0]]);
        assert_eq!((rotated.half_width, rotated.half_height), (20.0, 5.0));
        assert!(rotated.along[0] > 0.99);
    }

    /// A card-like image: `background` everywhere, `ink` where `paint` says.
    fn card(width: u32, height: u32, background: u8, ink: u8, paint: impl Fn(u32, u32) -> bool) -> RgbImage {
        RgbImage::from_fn(width, height, |x, y| {
            let level = if paint(x, y) { ink } else { background };
            Rgb([level, level, level])
        })
    }

    /// An "I" 6px wide from y 20 to 50 at x 40, and a neighbour's edge at x 90.
    fn letter_and_neighbour(x: u32, y: u32) -> bool {
        ((40..46).contains(&x) && (20..50).contains(&y)) || ((88..96).contains(&x) && (20..50).contains(&y))
    }

    const WORD: Corners = [[30.0, 15.0], [86.0, 15.0], [86.0, 55.0], [30.0, 55.0]];

    #[test]
    fn picks_out_dark_letters_on_a_light_box_and_leaves_the_next_word_out() {
        let mask = word_mask(&card(120, 80, 230, 20, letter_and_neighbour), &WORD, &Settings::default(), 0.0, false).unwrap();
        let ink: Vec<_> = mask.ink.ink().map(|(x, y)| (x + mask.origin[0] as usize, y + mask.origin[1] as usize)).collect();
        assert_eq!(ink.len(), 6 * 30);
        assert!(ink.iter().all(|&(x, _)| (40..46).contains(&x)));
        assert!((mask.stroke_width - 6.0).abs() < 1.5, "{}", mask.stroke_width);
    }

    #[test]
    fn picks_out_light_letters_on_a_dark_box_the_same_way() {
        let dark = word_mask(&card(120, 80, 230, 20, letter_and_neighbour), &WORD, &Settings::default(), 0.0, false).unwrap();
        let light = word_mask(&card(120, 80, 25, 240, letter_and_neighbour), &WORD, &Settings::default(), 0.0, false).unwrap();
        assert_eq!(dark.ink, light.ink);
    }

    #[test]
    fn picks_out_white_letters_not_their_black_shadow() {
        // White letters on a mid-grey box, with a black shadow 3px down and right.
        let image = RgbImage::from_fn(120, 80, |x, y| {
            let level = if letter_and_neighbour(x, y) {
                240
            } else if x >= 3 && y >= 3 && letter_and_neighbour(x - 3, y - 3) {
                10
            } else {
                90
            };
            Rgb([level, level, level])
        });
        let mask = word_mask(&image, &WORD, &Settings::default(), 0.0, false).unwrap();
        let plain = word_mask(&card(120, 80, 90, 240, letter_and_neighbour), &WORD, &Settings::default(), 0.0, false).unwrap();
        assert_eq!(mask.ink, plain.ink);
    }

    #[test]
    fn finds_the_letters_when_the_box_edge_runs_through_them() {
        // An E whose bars and stem lie along three sides of a box hugging it.
        let e = |x: u32, y: u32| {
            (30..70).contains(&x) && ((20..26).contains(&y) || (44..51).contains(&y) || (30..36).contains(&x) && (20..51).contains(&y))
        };
        let hugging: Corners = [[30.0, 20.0], [70.0, 20.0], [70.0, 50.0], [30.0, 50.0]];
        let mask = word_mask(&card(120, 80, 210, 20, e), &hugging, &Settings::default(), 0.0, false).unwrap();
        let ink: Vec<_> = mask.ink.ink().map(|(x, y)| (x as u32 + mask.origin[0] as u32, y as u32 + mask.origin[1] as u32)).collect();
        assert!(!ink.is_empty());
        assert!(ink.iter().all(|&(x, y)| e(x, y)), "ink off the letter");
        assert_eq!(ink.len(), (0..120).flat_map(|x| (0..80).map(move |y| (x, y))).filter(|&(x, y)| e(x, y)).count());
    }

    #[test]
    fn finds_dark_letters_in_a_light_bar_whose_surroundings_are_dark() {
        // A light name bar from y 12 to 58 in a dark frame, an I in it, and a
        // box whose ring round it is mostly the frame.
        let image = RgbImage::from_fn(120, 80, |x, y| {
            let level = if (40..46).contains(&x) && (20..50).contains(&y) {
                20
            } else if (12..58).contains(&y) {
                225
            } else {
                30
            };
            Rgb([level, level, level])
        });
        let word: Corners = [[10.0, 15.0], [110.0, 15.0], [110.0, 55.0], [10.0, 55.0]];
        let mask = word_mask(&image, &word, &Settings::default(), 0.0, false).unwrap();
        let ink: Vec<_> = mask.ink.ink().map(|(x, y)| (x + mask.origin[0] as usize, y + mask.origin[1] as usize)).collect();
        assert_eq!(ink.len(), 6 * 30);
        assert!(ink.iter().all(|&(x, y)| (40..46).contains(&x) && (20..50).contains(&y)));
    }

    #[test]
    fn finds_a_symbol_that_fills_most_of_its_box() {
        let disc = |x: u32, y: u32| ((x as f32 - 59.5).powi(2) + (y as f32 - 34.5).powi(2)).sqrt() <= 14.0;
        let tight: Corners = [[45.0, 20.0], [74.0, 20.0], [74.0, 49.0], [45.0, 49.0]];
        let mask = word_mask(&card(120, 80, 225, 20, disc), &tight, &Settings::default(), 0.0, false).unwrap();
        let ink: Vec<_> = mask.ink.ink().map(|(x, y)| (x as u32 + mask.origin[0] as u32, y as u32 + mask.origin[1] as u32)).collect();
        assert!(!ink.is_empty());
        assert!(ink.iter().all(|&(x, y)| disc(x, y)));
    }

    #[test]
    fn a_dash_longer_than_its_box_is_kept_when_the_cards_text_is_taller() {
        let dash = |x: u32, y: u32| (20..80).contains(&x) && (40..44).contains(&y);
        // The detector's box stops short of both ends of the dash.
        let short: Corners = [[28.0, 38.0], [72.0, 38.0], [72.0, 46.0], [28.0, 46.0]];
        let image = card(120, 80, 210, 20, dash);
        let alone = word_mask(&image, &short, &Settings::default(), 0.0, false).unwrap();
        assert_eq!(alone.ink.ink().count(), 0);
        let on_a_card = word_mask(&image, &short, &Settings::default(), 40.0, false).unwrap();
        assert_eq!(on_a_card.ink.ink().count(), 60 * 4);

        // Nor lost when the box sits a little above the dash.
        let high: Corners = [[28.0, 32.0], [72.0, 32.0], [72.0, 41.0], [28.0, 41.0]];
        let above = word_mask(&image, &high, &Settings::default(), 40.0, false).unwrap();
        assert_eq!(above.ink.ink().count(), 60 * 4);
    }

    #[test]
    fn thin_letters_are_cut_out_enlarged_and_map_back_onto_the_image() {
        let thin_i = |x: u32, y: u32| (40..43).contains(&x) && (20..50).contains(&y);
        let mask = word_mask(&card(120, 80, 230, 20, thin_i), &WORD, &Settings::default(), 0.0, true).unwrap();
        assert_eq!(mask.scale, 4.0);
        assert!((mask.stroke_width - 12.0).abs() < 1.5, "{}", mask.stroke_width);
        let mut corners = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for (x, y) in mask.ink.ink() {
            let [ix, iy] = mask.to_image(x as f32 + 0.5, y as f32 + 0.5);
            corners = (corners.0.min(ix), corners.1.min(iy), corners.2.max(ix), corners.3.max(iy));
        }
        // The letter's pixels run from 40 to 43 across and 20 to 50 down.
        assert!((corners.0 - 40.0).abs() < 0.5 && (corners.2 - 43.0).abs() < 0.5, "{corners:?}");
        assert!((corners.1 - 20.0).abs() < 0.5 && (corners.3 - 50.0).abs() < 0.5, "{corners:?}");
    }

    #[test]
    fn keeps_a_letter_the_box_clips_whole_but_not_a_line_running_through_the_margin() {
        // The box stops at x 43, half way across the letter; a frame line runs along y 58.
        let image = card(120, 80, 230, 20, |x, y| {
            letter_and_neighbour(x, y) || ((0..120).contains(&x) && (58..60).contains(&y))
        });
        let clipped: Corners = [[10.0, 15.0], [44.0, 15.0], [44.0, 55.0], [10.0, 55.0]];
        let mask = word_mask(&image, &clipped, &Settings::default(), 0.0, false).unwrap();
        let ink: Vec<_> = mask.ink.ink().map(|(x, y)| (x + mask.origin[0] as usize, y + mask.origin[1] as usize)).collect();
        assert_eq!(ink.len(), 6 * 30);
        assert!(ink.iter().all(|&(_, y)| y < 50));
    }
}
