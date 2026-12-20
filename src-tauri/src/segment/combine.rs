//! Putting a selection together from pieces, as Photoshop's Shift- and
//! Alt-clicks do: each piece is found on its own, then added to the selection
//! or cut out of it. Nothing already selected changes, except where the piece
//! meets it.
//!
//! A selection and a piece are fields over the working image - above 0 in
//! them, below 0 out - and are joined as fields, before any edge is traced, so
//! a join is never two edges that nearly meet. Two pieces found apart rarely
//! meet exactly, though: in painted art, neighbouring objects are parted by
//! the dark line drawn round them, which neither one's mask takes in, and
//! each mask's edge is out by a pixel or two besides. Adding one to the other
//! would leave a crack between them. So when a piece is added:
//!
//! - a gap narrower than `JOIN` between it and the selection is filled - just
//!   the gap, between the two, so where their edges run on in line the join
//!   leaves no bump;
//! - a hole the join closes in, between the two, is filled if it is thin - a
//!   pocket of the line between them that bulges wider than `JOIN` - though
//!   not a hole in either one, nor a wide one between them.
//!
//! And cutting a piece out takes with it any strip of the selection narrower
//! than `SLIVER` left between the piece and the selection's edge.

use crate::card_text::{components, Bitmap};

/// Gaps narrower than this many working pixels - about 1.5 mm on a card -
/// are closed when a piece is added. Neighbouring objects' masks on sample
/// cards were up to 1 mm apart where the line between them was painted.
pub const JOIN: f32 = 16.0;

/// A hole closed in between a piece and the selection is filled if nowhere
/// in it is further than this many working pixels - about 0.9 mm - from them.
pub const SEAM: f32 = 10.0;

/// Strips narrower than this many working pixels - about half a millimetre -
/// are cleared when a piece is cut out.
pub const SLIVER: f32 = 6.0;

/// What a closed gap or a cleared strip is set to: just in, or just out.
const EDGE: f32 = 0.5;

/// A rectangle of pixels, `x0..x1` by `y0..y1`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Window {
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
}

impl Window {
    fn width(&self) -> usize {
        self.x1 - self.x0
    }

    fn height(&self) -> usize {
        self.y1 - self.y0
    }
}

/// The box round where `field` is above 0, grown by `margin` and kept to the
/// image; none if it is nowhere above 0.
fn window_round(field: &[f32], width: usize, height: usize, margin: usize) -> Option<Window> {
    let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0, 0);
    for (i, &value) in field.iter().enumerate() {
        if value > 0.0 {
            let (x, y) = (i % width, i / width);
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x + 1);
            y1 = y1.max(y + 1);
        }
    }
    (x0 != usize::MAX).then(|| Window {
        x0: x0.saturating_sub(margin),
        y0: y0.saturating_sub(margin),
        x1: (x1 + margin).min(width),
        y1: (y1 + margin).min(height),
    })
}

/// No pixel in reach: further than any image.
const FAR: f32 = 1e6;

/// For each pixel of `window`, the way to the nearest pixel where `inside`
/// holds - (0, 0) for those - by an 8-neighbour sequential Euclidean distance
/// transform (8SSEDT): exact, bar the odd pixel a fraction out. `[FAR, FAR]`
/// with none in reach.
fn nearest(inside: impl Fn(usize) -> bool, width: usize, window: Window) -> Vec<[f32; 2]> {
    let (w, h) = (window.width(), window.height());
    let mut way = vec![[FAR, FAR]; w * h];
    for y in 0..h {
        for x in 0..w {
            if inside((window.y0 + y) * width + window.x0 + x) {
                way[y * w + x] = [0.0, 0.0];
            }
        }
    }
    let length = |v: [f32; 2]| v[0] * v[0] + v[1] * v[1];
    // The way through the neighbour `step` away, if it is shorter.
    let through = |way: &mut Vec<[f32; 2]>, x: usize, y: usize, step: (i64, i64)| {
        let (nx, ny) = (x as i64 + step.0, y as i64 + step.1);
        if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
            return;
        }
        let there = way[ny as usize * w + nx as usize];
        if there[0] >= FAR {
            return;
        }
        let candidate = [there[0] + step.0 as f32, there[1] + step.1 as f32];
        if length(candidate) < length(way[y * w + x]) {
            way[y * w + x] = candidate;
        }
    };
    for y in 0..h {
        for x in 0..w {
            for step in [(-1, 0), (-1, -1), (0, -1), (1, -1)] {
                through(&mut way, x, y, step);
            }
        }
        for x in (0..w).rev() {
            through(&mut way, x, y, (1, 0));
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            for step in [(1, 0), (1, 1), (0, 1), (-1, 1)] {
                through(&mut way, x, y, step);
            }
        }
        for x in 0..w {
            through(&mut way, x, y, (-1, 0));
        }
    }
    way
}

/// Whether a pixel lies between two things, the ways to their nearest
/// pixels being `a` and `b`: within `span` of both together, and with them on
/// opposite sides - more than 150 degrees apart - so the corners outside two
/// edges in line are not filled in.
fn between(a: [f32; 2], b: [f32; 2], span: f32) -> bool {
    let (da, db) = (a[0].hypot(a[1]), b[0].hypot(b[1]));
    da + db < span && a[0] * b[0] + a[1] * b[1] < -0.866 * da * db
}

/// Where joining or cutting can change more than the two fields' own edges:
/// the piece and what is within reach of it.
fn reach(piece: &[f32], width: usize, height: usize, distance: f32) -> Option<Window> {
    // A pixel that matters is within `distance` of the piece, and what it is
    // measured to is within `distance` of it.
    window_round(piece, width, height, 2 * distance.ceil() as usize + 2)
}

/// Adds `piece` to `selection`: what either has, and the gaps between them
/// closed - only between them, so edges in line stay straight across the
/// join. An empty selection becomes the piece. `Building::add` is this,
/// remembering what was cut out.
#[cfg(test)]
pub fn add(selection: &mut [f32], piece: &[f32], width: usize, height: usize) {
    join(selection, piece, width, height, None);
}

/// `add`, leaving the pixels in `cut` - cut out on purpose - out of the gaps
/// and seams it closes.
fn join(selection: &mut [f32], piece: &[f32], width: usize, height: usize, cut: Option<&[bool]>) {
    let is_cut = |i: usize| cut.is_some_and(|cut| cut[i]);
    let Some(window) = reach(piece, width, height, JOIN) else { return };
    let (w, h) = (window.width(), window.height());
    let index = |x: usize, y: usize| (window.y0 + y) * width + window.x0 + x;
    let was_selected: Vec<bool> = (0..w * h).map(|k| selection[index(k % w, k / w)] > 0.0).collect();
    let to_selection = nearest(|i| selection[i] > 0.0, width, window);
    let to_piece = nearest(|i| piece[i] > 0.0, width, window);
    for (s, &p) in selection.iter_mut().zip(piece) {
        *s = s.max(p);
    }
    for y in 0..h {
        for x in 0..w {
            let k = y * w + x;
            let i = index(x, y);
            // On a short way across from one to the other: in the gap between them.
            if selection[i] <= 0.0 && !is_cut(i) && between(to_selection[k], to_piece[k], JOIN) {
                selection[i] = EDGE;
            }
        }
    }
    fill_seams(selection, piece, &was_selected, width, window, &is_cut);
}

/// Fills the holes adding a piece closed in between it and what was
/// selected before - those touching both - where they are thin: nowhere
/// further than `SEAM` from the selection.
fn fill_seams(
    selection: &mut [f32],
    piece: &[f32],
    was_selected: &[bool],
    width: usize,
    window: Window,
    is_cut: &dyn Fn(usize) -> bool,
) {
    let (w, h) = (window.width(), window.height());
    let index = |x: usize, y: usize| (window.y0 + y) * width + window.x0 + x;
    let mut selected = Bitmap::new(w, h);
    for y in 0..h {
        for x in 0..w {
            selected.set(x, y, selection[index(x, y)] > 0.0);
        }
    }
    let mut to_selected: Option<Vec<[f32; 2]>> = None;
    for hole in components(&selected, false) {
        // Open to the window's edge: not closed in here, or not a hole at all.
        if hole.pixels.iter().any(|&(x, y)| x == 0 || y == 0 || x + 1 == w || y + 1 == h) {
            continue;
        }
        let touches = |is: &dyn Fn(usize, usize) -> bool| {
            hole.pixels.iter().any(|&(x, y)| [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)].iter().any(|&(nx, ny)| is(nx, ny)))
        };
        if !touches(&|x, y| was_selected[y * w + x]) || !touches(&|x, y| piece[index(x, y)] > 0.0) {
            continue;
        }
        // Cut out on purpose: not a seam to close.
        if hole.pixels.iter().any(|&(x, y)| is_cut(index(x, y))) {
            continue;
        }
        let way = to_selected.get_or_insert_with(|| nearest(|i| selection[i] > 0.0, width, window));
        let thin = hole.pixels.iter().all(|&(x, y)| {
            let [dx, dy] = way[y * w + x];
            dx.hypot(dy) <= SEAM
        });
        if thin {
            for (x, y) in hole.pixels {
                selection[index(x, y)] = EDGE;
            }
        }
    }
}

/// Cuts `piece` out of `selection`, with any strip of it left too thin
/// between the piece and the selection's edge.
pub fn subtract(selection: &mut [f32], piece: &[f32], width: usize, height: usize) {
    let Some(window) = reach(piece, width, height, SLIVER) else { return };
    let to_outside = nearest(|i| selection[i] <= 0.0, width, window);
    let to_piece = nearest(|i| piece[i] > 0.0, width, window);
    for (s, &p) in selection.iter_mut().zip(piece) {
        *s = s.min(-p);
    }
    for y in 0..window.height() {
        for x in 0..window.width() {
            let k = y * window.width() + x;
            let i = (window.y0 + y) * width + window.x0 + x;
            if selection[i] > 0.0 && between(to_outside[k], to_piece[k], SLIVER) {
                selection[i] = -EDGE;
            }
        }
    }
}

/// A selection put together from pieces in turn, remembering what was cut
/// out of it on purpose - so that neither joining later pieces to it nor
/// filling its holes puts that back.
pub struct Building {
    pub field: Vec<f32>,
    cut: Vec<bool>,
    width: usize,
    height: usize,
}

impl Building {
    /// Nothing selected yet. Pieces' fields are finite everywhere, so after
    /// the first is added none of this is left.
    pub fn new(width: usize, height: usize) -> Building {
        Building { field: vec![f32::NEG_INFINITY; width * height], cut: vec![false; width * height], width, height }
    }

    /// Adds `piece`, joining it on; what it covers is no longer cut out.
    pub fn add(&mut self, piece: &[f32]) {
        join(&mut self.field, piece, self.width, self.height, Some(&self.cut));
        for (cut, &p) in self.cut.iter_mut().zip(piece) {
            if p > 0.0 {
                *cut = false;
            }
        }
    }

    /// Cuts `piece` out, and remembers what went: the piece, and any strip
    /// left too thin beside it.
    pub fn subtract(&mut self, piece: &[f32]) {
        let was: Vec<bool> = self.field.iter().map(|&v| v > 0.0).collect();
        subtract(&mut self.field, piece, self.width, self.height);
        for (i, cut) in self.cut.iter_mut().enumerate() {
            if piece[i] > 0.0 || (was[i] && self.field[i] <= 0.0) {
                *cut = true;
            }
        }
    }

    /// Fills the holes in the selection - but not those cut out on purpose.
    pub fn fill_holes(&mut self) {
        let (width, height) = (self.width, self.height);
        let mut selected = Bitmap::new(width, height);
        for (i, &v) in self.field.iter().enumerate() {
            selected.set(i % width, i / width, v > 0.0);
        }
        for hole in components(&selected, false) {
            let open = hole.pixels.iter().any(|&(x, y)| x == 0 || y == 0 || x + 1 == width || y + 1 == height);
            if open || hole.pixels.iter().any(|&(x, y)| self.cut[y * width + x]) {
                continue;
            }
            for (x, y) in hole.pixels {
                self.field[y * width + x] = EDGE;
            }
        }
    }
}

/// Grows `field` by `by` pixels all round: everywhere within `by` of where
/// it is above 0 comes in, so its edge moves `by` out.
pub fn grow(field: &mut [f32], width: usize, height: usize, by: f32) {
    if by <= 0.0 {
        return;
    }
    let Some(window) = window_round(field, width, height, by.ceil() as usize + 2) else { return };
    let to_inside = nearest(|i| field[i] > 0.0, width, window);
    for y in 0..window.height() {
        for x in 0..window.width() {
            let i = (window.y0 + y) * width + window.x0 + x;
            if field[i] <= 0.0 {
                let [dx, dy] = to_inside[y * window.width() + x];
                // Measured from the middle of the nearest pixel in, whose
                // edge is half a pixel out from it.
                field[i] = by + EDGE - dx.hypot(dy);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 90;
    const H: usize = 60;

    /// 1 inside the rectangle `x0..x1` by `y0..y1`, -1 outside.
    fn rect(x0: usize, y0: usize, x1: usize, y1: usize) -> Vec<f32> {
        (0..W * H)
            .map(|i| {
                let (x, y) = (i % W, i / W);
                if (x0..x1).contains(&x) && (y0..y1).contains(&y) { 1.0 } else { -1.0 }
            })
            .collect()
    }

    fn inside(field: &[f32]) -> usize {
        field.iter().filter(|&&v| v > 0.0).count()
    }

    fn is_in(field: &[f32], x: usize, y: usize) -> bool {
        field[y * W + x] > 0.0
    }

    #[test]
    fn finds_the_way_to_the_nearest_pixel_in() {
        let mut field = vec![-1.0; W * H];
        field[20 * W + 30] = 1.0;
        field[40 * W + 70] = 1.0;
        let window = Window { x0: 0, y0: 0, x1: W, y1: H };
        let way = nearest(|i| field[i] > 0.0, W, window);
        assert_eq!(way[20 * W + 30], [0.0, 0.0]);
        assert_eq!(way[20 * W + 35], [-5.0, 0.0]);
        assert_eq!(way[24 * W + 33], [-3.0, -4.0]);
        assert_eq!(way[45 * W + 66], [4.0, -5.0]);
    }

    #[test]
    fn keeps_edges_in_line_straight_across_the_join() {
        // Two boxes side by side, tops and bottoms in line, a 4 pixel gap between.
        let mut selection = rect(10, 20, 40, 40);
        add(&mut selection, &rect(44, 20, 80, 40), W, H);
        for x in 10..80 {
            assert!(is_in(&selection, x, 20) && is_in(&selection, x, 39), "a notch at {x}");
            assert!(!is_in(&selection, x, 19) && !is_in(&selection, x, 40), "a bump at {x}");
        }
    }

    #[test]
    fn closes_a_gap_as_wide_as_a_painted_outline_between_two_pieces() {
        // Two boxes with a 10 pixel gap between them, x 20 to 29.
        let mut selection = rect(5, 10, 20, 40);
        add(&mut selection, &rect(30, 10, 50, 40), W, H);
        for y in 10..40 {
            for x in 5..50 {
                assert!(is_in(&selection, x, y), "a crack at {x}, {y}");
            }
        }
        // Nothing grows above or below them, bar the corners where they meet.
        assert!(!is_in(&selection, 10, 7) && !is_in(&selection, 42, 43));
    }

    #[test]
    fn fills_a_thin_pocket_closed_in_between_two_pieces() {
        // Two boxes meeting at their ends, with a pocket 20 pixels across
        // between them in the middle - too wide for the gap to be bridged.
        let mut selection = rect(5, 10, 40, 50);
        let mut piece = rect(60, 10, 85, 50);
        for (i, v) in piece.iter_mut().enumerate() {
            let (x, y) = (i % W, i / W);
            if (40..60).contains(&x) && ((10..14).contains(&y) || (46..50).contains(&y)) {
                *v = 1.0;
            }
        }
        add(&mut selection, &piece, W, H);
        for y in 10..50 {
            for x in 5..85 {
                assert!(is_in(&selection, x, y), "a hole at {x}, {y}");
            }
        }
    }

    #[test]
    fn keeps_a_wide_hole_between_two_pieces_and_a_hole_in_one() {
        // A frame in two halves round a wide hole, and a small hole in the
        // first half.
        let mut selection = rect(5, 5, 45, 55);
        for y in 15..45 {
            for x in 20..45 {
                selection[y * W + x] = -1.0;
            }
        }
        selection[30 * W + 10] = -1.0;
        let mut piece = rect(45, 5, 85, 55);
        for y in 15..45 {
            for x in 45..70 {
                piece[y * W + x] = -1.0;
            }
        }
        add(&mut selection, &piece, W, H);
        assert!(!is_in(&selection, 45, 30), "the wide hole between them filled");
        assert!(!is_in(&selection, 10, 30), "the first half's hole filled");
    }

    #[test]
    fn keeps_pieces_further_apart_separate() {
        let mut selection = rect(5, 10, 20, 40);
        add(&mut selection, &rect(35, 10, 55, 40), W, H);
        assert!(!is_in(&selection, 27, 25));
        assert_eq!(inside(&selection), 15 * 30 + 20 * 30);
    }

    #[test]
    fn leaves_what_is_away_from_the_join_as_it_was() {
        let first = rect(5, 5, 30, 55);
        let mut selection = first.clone();
        add(&mut selection, &rect(32, 25, 60, 35), W, H);
        // The first box's far side, and its corners away from the join, are untouched.
        for y in 0..H {
            for x in 0..18 {
                assert_eq!(selection[y * W + x], first[y * W + x], "{x}, {y}");
            }
        }
    }

    #[test]
    fn adding_to_nothing_gives_the_piece() {
        let mut selection = vec![-1.0; W * H];
        let piece = rect(10, 10, 20, 20);
        add(&mut selection, &piece, W, H);
        assert_eq!(selection, piece);
    }

    #[test]
    fn cutting_out_takes_the_strip_left_thin_along_the_edge() {
        // A box, with a piece cut from it that stops 3 pixels short of its right side.
        let mut selection = rect(5, 5, 60, 55);
        subtract(&mut selection, &rect(20, 20, 57, 40), W, H);
        for y in 20..40 {
            for x in 20..60 {
                assert!(!is_in(&selection, x, y), "a sliver at {x}, {y}");
            }
        }
        // The rest of the box is kept, the strips above and below the cut too.
        assert!(is_in(&selection, 10, 30) && is_in(&selection, 40, 10) && is_in(&selection, 59, 10));
    }

    #[test]
    fn cutting_out_a_hole_leaves_the_rest() {
        let mut selection = rect(5, 5, 85, 55);
        subtract(&mut selection, &rect(30, 20, 50, 40), W, H);
        assert_eq!(inside(&selection), 80 * 50 - 20 * 20);
    }

    #[test]
    fn grows_a_field_by_a_set_distance_all_round() {
        let mut field = rect(30, 20, 60, 40);
        grow(&mut field, W, H, 3.0);
        // Three pixels further out on every side, and no further.
        assert!(is_in(&field, 27, 30) && !is_in(&field, 26, 30));
        assert!(is_in(&field, 62, 30) && !is_in(&field, 63, 30));
        assert!(is_in(&field, 45, 17) && !is_in(&field, 45, 16));
        assert!(is_in(&field, 45, 42) && !is_in(&field, 45, 43));
        // Rounded at the corners, as a distance is.
        assert!(is_in(&field, 28, 18) && !is_in(&field, 27, 17));
        // Nothing to grow, and growing by nothing, change nothing.
        let mut empty = vec![-1.0; W * H];
        grow(&mut empty, W, H, 3.0);
        assert_eq!(inside(&empty), 0);
        let mut same = rect(30, 20, 60, 40);
        grow(&mut same, W, H, 0.0);
        assert_eq!(same, rect(30, 20, 60, 40));
    }

    #[test]
    fn joining_a_piece_never_fills_back_what_was_cut_out() {
        // A selection with its end cut off, then a piece added just past
        // where it was: the gap between them is not closed over the cut.
        let mut building = Building::new(W, H);
        building.add(&rect(10, 10, 40, 50));
        building.subtract(&rect(30, 10, 40, 50));
        building.add(&rect(43, 10, 60, 50));
        assert!(!is_in(&building.field, 35, 30), "what was cut off stays off");
        // Without remembering the cut, the join fills it back in.
        let mut plain = rect(10, 10, 40, 50);
        subtract(&mut plain, &rect(30, 10, 40, 50), W, H);
        add(&mut plain, &rect(43, 10, 60, 50), W, H);
        assert!(is_in(&plain, 35, 30));
        // Adding over the cut puts it back.
        building.add(&rect(28, 10, 44, 50));
        assert!(is_in(&building.field, 35, 30));
    }

    #[test]
    fn fills_holes_but_not_those_cut_out_on_purpose() {
        let mut ring = rect(10, 10, 60, 50);
        for y in 20..30 {
            for x in 20..30 {
                ring[y * W + x] = -1.0;
            }
        }
        let mut building = Building::new(W, H);
        building.add(&ring);
        building.subtract(&rect(40, 30, 50, 40));
        building.fill_holes();
        assert!(is_in(&building.field, 25, 25), "the hole the piece had is filled");
        assert!(!is_in(&building.field, 45, 35), "the hole cut out stays");
    }
}
