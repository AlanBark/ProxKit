//! From a centre line to a pen-tool path: the fewest straight lines and cubic
//! Bezier curves that stay within a set distance of it, as a pen tool draws
//! them - anchors joined by lines or curves, each curve shaped by the handles
//! of the anchors at its ends.
//!
//! The line is first cut where it turns a corner, and where it runs straight
//! for a long stretch, which becomes one straight line. Each stretch between
//! is fitted as in Schneider's "An Algorithm for Automatically Fitting
//! Digitized Curves" (Graphics Gems, 1990): one straight line if that is close
//! enough, else one cubic, its handles found by least squares and refined by
//! Newton-Raphson reparameterisation; failing that, it is split at the point
//! furthest off and each side fitted the same way, with the same tangent at
//! the split, so the path stays smooth through it.

/// An anchor of a pen-tool path, in the bitmap's pixels, with where its
/// handles point - none on a side where the path leaves it straight.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StrokePoint {
    pub x: f32,
    pub y: f32,
    pub handle_in: Option<[f32; 2]>,
    pub handle_out: Option<[f32; 2]>,
    /// Whether the path runs smoothly through it, its handles in line, rather
    /// than turning a corner.
    pub smooth: bool,
}

impl StrokePoint {
    /// An anchor with no handles: the lines either side of it are straight.
    pub fn corner(x: f32, y: f32) -> StrokePoint {
        StrokePoint { x, y, handle_in: None, handle_out: None, smooth: false }
    }
}

/// How finely a curved stretch is sampled to fit it, in pixels.
const STEP: f64 = 0.5;
/// Newton-Raphson passes before a curve that nearly fits is split instead.
const ITERATIONS: usize = 8;
/// Curves at most this many times the tolerance off are worth refining.
const WORTH_REFINING: f64 = 4.0;

type P = [f64; 2];

fn add(a: P, b: P) -> P {
    [a[0] + b[0], a[1] + b[1]]
}

fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1]]
}

fn scale(a: P, s: f64) -> P {
    [a[0] * s, a[1] * s]
}

fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn length(a: P) -> f64 {
    a[0].hypot(a[1])
}

fn unit(a: P) -> Option<P> {
    let l = length(a);
    (l > 1e-12).then(|| scale(a, 1.0 / l))
}

fn distance_to_segment(p: P, a: P, b: P) -> f64 {
    let ab = sub(b, a);
    let len2 = dot(ab, ab);
    if len2 == 0.0 {
        return length(sub(p, a));
    }
    let t = (dot(sub(p, a), ab) / len2).clamp(0.0, 1.0);
    length(sub(p, add(a, scale(ab, t))))
}

/// The angle a polyline turns through at `here`, in radians, from 0 to π.
fn turn(before: P, here: P, after: P) -> f64 {
    let (incoming, outgoing) = (sub(here, before), sub(after, here));
    (incoming[0] * outgoing[1] - incoming[1] * outgoing[0]).atan2(dot(incoming, outgoing)).abs()
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Piece {
    Line(P, P),
    Cubic([P; 4]),
}

impl Piece {
    fn from(&self) -> P {
        match self {
            Piece::Line(a, _) => *a,
            Piece::Cubic(c) => c[0],
        }
    }

    fn to(&self) -> P {
        match self {
            Piece::Line(_, b) => *b,
            Piece::Cubic(c) => c[3],
        }
    }

    fn is_line(&self) -> bool {
        matches!(self, Piece::Line(..))
    }
}

/// Pieces of a path in order, and whether each join between neighbours is
/// smooth - `joins[k]` between `pieces[k]` and `pieces[k + 1]`.
#[derive(Default)]
struct Fitted {
    pieces: Vec<Piece>,
    joins: Vec<bool>,
}

impl Fitted {
    fn one(piece: Piece) -> Fitted {
        Fitted { pieces: vec![piece], joins: Vec::new() }
    }

    /// `self` then `next`, joined smoothly if `smooth` - unless both sides
    /// of the join are straight, when it is a corner however slight.
    fn then(mut self, next: Fitted, smooth: bool) -> Fitted {
        if let (Some(last), Some(first)) = (self.pieces.last(), next.pieces.first()) {
            self.joins.push(smooth && !(last.is_line() && first.is_line()));
        }
        self.pieces.extend(next.pieces);
        self.joins.extend(next.joins);
        self
    }
}

fn bezier(c: &[P; 4], t: f64) -> P {
    let u = 1.0 - t;
    let (b0, b1, b2, b3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
    [
        b0 * c[0][0] + b1 * c[1][0] + b2 * c[2][0] + b3 * c[3][0],
        b0 * c[0][1] + b1 * c[1][1] + b2 * c[2][1] + b3 * c[3][1],
    ]
}

/// First and second derivatives of a cubic at `t`.
fn derivatives(c: &[P; 4], t: f64) -> (P, P) {
    let u = 1.0 - t;
    let d = [scale(sub(c[1], c[0]), 3.0), scale(sub(c[2], c[1]), 3.0), scale(sub(c[3], c[2]), 3.0)];
    let first = add(add(scale(d[0], u * u), scale(d[1], 2.0 * u * t)), scale(d[2], t * t));
    let dd = [scale(sub(d[1], d[0]), 2.0), scale(sub(d[2], d[1]), 2.0)];
    let second = add(scale(dd[0], u), scale(dd[1], t));
    (first, second)
}

/// Whether every point is within `tolerance` of the straight line between the first and last.
fn fits_line(points: &[P], tolerance: f64) -> bool {
    let (a, b) = (points[0], points[points.len() - 1]);
    length(sub(b, a)) > 1e-9 && points.iter().all(|&p| distance_to_segment(p, a, b) <= tolerance)
}

/// Each point's distance along the points, from 0 at the first to 1 at the last.
fn chord_lengths(points: &[P]) -> Vec<f64> {
    let mut u = Vec::with_capacity(points.len());
    let mut total = 0.0;
    u.push(0.0);
    for pair in points.windows(2) {
        total += length(sub(pair[1], pair[0]));
        u.push(total);
    }
    if total > 0.0 {
        u.iter_mut().for_each(|v| *v /= total);
    }
    u
}

/// The cubic from the first point to the last, leaving along `t1` and
/// arriving along `t2`, whose handle lengths put it nearest the points at
/// parameters `u` - least squares. A third of the way along the chord for
/// both when that has no sensible answer (Schneider, after Wu and Barsky).
fn generate_bezier(points: &[P], u: &[f64], t1: P, t2: P) -> [P; 4] {
    let (p0, p3) = (points[0], points[points.len() - 1]);
    let (mut c11, mut c12, mut c22, mut x1, mut x2) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (&p, &t) in points.iter().zip(u) {
        let s = 1.0 - t;
        let (b0, b1, b2, b3) = (s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t);
        let a1 = scale(t1, b1);
        let a2 = scale(t2, -b2);
        let rest = sub(p, add(scale(p0, b0 + b1), scale(p3, b2 + b3)));
        c11 += dot(a1, a1);
        c12 += dot(a1, a2);
        c22 += dot(a2, a2);
        x1 += dot(a1, rest);
        x2 += dot(a2, rest);
    }
    let chord = length(sub(p3, p0));
    let det = c11 * c22 - c12 * c12;
    let (mut alpha1, mut alpha2) = if det.abs() > 1e-12 {
        ((x1 * c22 - x2 * c12) / det, (c11 * x2 - c12 * x1) / det)
    } else {
        (0.0, 0.0)
    };
    let epsilon = 1e-6 * chord;
    // Handles that point backwards, or reach past each other along the
    // chord, make loops: fall back to the heuristic (as Paper.js does).
    let overshoot = alpha1 * dot(t1, sub(p3, p0)) + alpha2 * dot(t2, sub(p3, p0)) > chord * chord;
    if alpha1 < epsilon || alpha2 < epsilon || overshoot {
        alpha1 = chord / 3.0;
        alpha2 = chord / 3.0;
    }
    [p0, add(p0, scale(t1, alpha1)), sub(p3, scale(t2, alpha2)), p3]
}

/// The furthest any point is from where the cubic puts it, and which point that is.
fn max_error(points: &[P], curve: &[P; 4], u: &[f64]) -> (f64, usize) {
    let mut worst = (0.0, points.len() / 2);
    for i in 1..points.len() - 1 {
        let d = length(sub(bezier(curve, u[i]), points[i]));
        if d > worst.0 {
            worst = (d, i);
        }
    }
    worst
}

/// Better parameters for the points on `curve`: a Newton-Raphson step each
/// towards the nearest point of the curve. None if they come out of order.
fn reparameterize(points: &[P], u: &[f64], curve: &[P; 4]) -> Option<Vec<f64>> {
    let next: Vec<f64> = points
        .iter()
        .zip(u)
        .map(|(&p, &t)| {
            let off = sub(bezier(curve, t), p);
            let (d1, d2) = derivatives(curve, t);
            let denominator = dot(d1, d1) + dot(off, d2);
            if denominator.abs() < 1e-12 { t } else { (t - dot(off, d1) / denominator).clamp(0.0, 1.0) }
        })
        .collect();
    next.windows(2).all(|pair| pair[0] <= pair[1]).then_some(next)
}

/// The way the points head at `i`, from those `reach` either side of it.
fn tangent_at(points: &[P], i: usize, reach: usize) -> P {
    let before = points[i.saturating_sub(reach)];
    let after = points[(i + reach).min(points.len() - 1)];
    unit(sub(after, before)).unwrap_or([1.0, 0.0])
}

/// The way the points set off from the first, from a one-sided difference
/// over those within `reach` - second order, so a curve's own bend does not
/// skew it.
fn start_tangent(points: &[P], reach: usize) -> P {
    let n = points.len();
    let k = (reach / 2).max(1);
    let direction = if 2 * k < n {
        let (p0, p1, p2) = (points[0], points[k], points[2 * k]);
        [4.0 * p1[0] - 3.0 * p0[0] - p2[0], 4.0 * p1[1] - 3.0 * p0[1] - p2[1]]
    } else {
        sub(points[n - 1], points[0])
    };
    unit(direction).or_else(|| unit(sub(points[n - 1], points[0]))).unwrap_or([1.0, 0.0])
}

/// The way the points arrive at the last.
fn end_tangent(points: &[P], reach: usize) -> P {
    let reversed: Vec<P> = points.iter().rev().copied().collect();
    scale(start_tangent(&reversed, reach), -1.0)
}

/// Points every `STEP` or so along the polyline, its first and last included.
fn resample(points: &[P]) -> Vec<P> {
    let mut out = vec![points[0]];
    let mut carried = 0.0;
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let step = length(sub(b, a));
        let mut along = STEP - carried;
        while along < step {
            out.push(add(a, scale(sub(b, a), along / step)));
            along += STEP;
        }
        carried = step - (along - STEP);
    }
    let last = points[points.len() - 1];
    if length(sub(last, out[out.len() - 1])) < 0.25 * STEP && out.len() > 1 {
        out.pop();
    }
    out.push(last);
    out
}

/// Fits a stretch of points leaving the first along `t1` and arriving at the
/// last along `t2`: a straight line or one cubic if either is within
/// `tolerance`, else split at the point furthest off and each side fitted.
fn fit_run(points: &[P], t1: P, t2: P, tolerance: f64, reach: usize) -> Fitted {
    let n = points.len();
    let (first, last) = (points[0], points[n - 1]);
    if n <= 2 || fits_line(points, tolerance) {
        return Fitted::one(Piece::Line(first, last));
    }

    let mut u = chord_lengths(points);
    let mut curve = generate_bezier(points, &u, t1, t2);
    let (mut error, mut split) = max_error(points, &curve, &u);
    if error <= tolerance {
        return Fitted::one(Piece::Cubic(curve));
    }
    if error <= WORTH_REFINING * tolerance {
        for _ in 0..ITERATIONS {
            let Some(better) = reparameterize(points, &u, &curve) else { break };
            u = better;
            curve = generate_bezier(points, &u, t1, t2);
            (error, split) = max_error(points, &curve, &u);
            if error <= tolerance {
                return Fitted::one(Piece::Cubic(curve));
            }
        }
    }

    let split = split.clamp(1, n - 2);
    let (left, right) = (&points[..=split], &points[split..]);
    // A side that is straight sets the tangent, so the curve beside it
    // carries on in line with it.
    let (left_line, right_line) = (fits_line(left, tolerance), fits_line(right, tolerance));
    let centre = if left_line && !right_line {
        unit(sub(left[left.len() - 1], left[0]))
    } else if right_line && !left_line {
        unit(sub(right[right.len() - 1], right[0]))
    } else {
        None
    }
    .unwrap_or_else(|| tangent_at(points, split, reach));
    fit_run(left, t1, centre, tolerance, reach).then(fit_run(right, centre, t2, tolerance, reach), true)
}

/// Ramer-Douglas-Peucker over `points[from..=to]`: the indices to keep so the
/// rest stay within `tolerance` of the lines between them, ends included.
fn simplify_indices(points: &[P], from: usize, to: usize, tolerance: f64) -> Vec<usize> {
    fn mark(points: &[P], from: usize, to: usize, tolerance: f64, keep: &mut Vec<usize>) {
        if to <= from + 1 {
            return;
        }
        let (mut far, mut far_distance) = (from, 0.0);
        for (i, &p) in points.iter().enumerate().take(to).skip(from + 1) {
            let d = distance_to_segment(p, points[from], points[to]);
            if d > far_distance {
                far = i;
                far_distance = d;
            }
        }
        if far_distance > tolerance {
            mark(points, from, far, tolerance, keep);
            keep.push(far);
            mark(points, far, to, tolerance, keep);
        }
    }
    let mut keep = vec![from];
    mark(points, from, to, tolerance, &mut keep);
    keep.push(to);
    keep
}

/// How a stroke is cut up before fitting: where, and how it joins there.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Cut {
    at: usize,
    /// A corner, rather than a smooth join between a straight stretch and a curve.
    corner: bool,
}

/// What to fit between two cuts.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Section {
    Straight,
    Curve,
}

/// The point `distance` along the line from point `at`, forwards or back -
/// round and round if it is a loop, whose points repeat the first at the end;
/// as far as the line goes if not.
fn walk(points: &[P], closed: bool, at: usize, distance: f64, forward: bool) -> P {
    let n = points.len();
    let mut i = at;
    let mut travelled = 0.0;
    loop {
        let next = match (forward, closed) {
            (true, _) if i + 1 < n => i + 1,
            (true, true) => 1,
            (false, _) if i > 0 => i - 1,
            (false, true) => n - 2,
            _ => return points[i],
        };
        let step = length(sub(points[next], points[i]));
        if travelled + step >= distance {
            let t = if step > 0.0 { (distance - travelled) / step } else { 0.0 };
            return add(points[i], scale(sub(points[next], points[i]), t));
        }
        travelled += step;
        i = next;
        if i == at {
            return points[i];
        }
    }
}

/// Where a line turns its corners and runs straight: the points simplified,
/// whether each kept point is a corner, and whether each stretch between
/// kept points is long enough to be drawn straight.
///
/// How far it turns at a point is judged between where it is `reach` before
/// and after, so a wobble along the line is not taken for a corner; and of
/// corners closer together than that, only the sharpest counts.
struct Layout {
    kept: Vec<usize>,
    corner: Vec<bool>,
    straight: Vec<bool>,
}

impl Layout {
    /// For a loop, `points` repeats its first point at the end.
    fn new(points: &[P], closed: bool, simplify: f64, corner: f64, long: f64, reach: f64, tolerance: f64) -> Layout {
        let n = points.len();
        let kept = simplify_indices(points, 0, n - 1, simplify);
        let m = kept.len();
        let mut along = vec![0.0; n];
        for i in 1..n {
            along[i] = along[i - 1] + length(sub(points[i], points[i - 1]));
        }
        let total = along[n - 1];
        let gap = |a: usize, b: usize| {
            let d = (along[a] - along[b]).abs();
            if closed { d.min(total - d) } else { d }
        };

        // How sharply each kept point turns, and so which could be corners.
        let turns: Vec<f64> = (0..m)
            .map(|j| {
                let i = kept[j];
                if !closed && (j == 0 || j == m - 1) {
                    return f64::INFINITY;
                }
                let at = if closed && j == m - 1 { 0 } else { i };
                turn(walk(points, closed, at, reach, false), points[at], walk(points, closed, at, reach, true))
            })
            .collect();
        let mut order: Vec<usize> = (0..m).filter(|&j| turns[j] >= corner).collect();
        order.sort_by(|&a, &b| turns[b].total_cmp(&turns[a]));
        let mut corners = vec![false; m];
        let mut taken: Vec<usize> = Vec::new();
        for j in order {
            // A loop's last kept point is its first again.
            let same_as_first = closed && j == m - 1;
            let point = if same_as_first { 0 } else { kept[j] };
            if same_as_first && corners[0] {
                corners[j] = true;
                continue;
            }
            if taken.iter().all(|&t| gap(t, point) >= reach || turns[j] == f64::INFINITY) {
                taken.push(point);
                corners[j] = true;
                if closed && j == 0 {
                    corners[m - 1] = true;
                }
            }
        }
        let straight = kept
            .windows(2)
            .map(|pair| {
                length(sub(points[pair[1]], points[pair[0]])) >= long && fits_line(&points[pair[0]..=pair[1]], tolerance)
            })
            .collect();
        Layout { kept, corner: corners, straight }
    }
}

/// Settings for `fit_stroke`, in the bitmap's pixels.
pub struct FitSettings {
    /// How far the path may stray from the centre line.
    pub tolerance: f32,
    /// A centre line turning at least this many degrees turns a corner there.
    pub corner: f32,
    /// Stretches straight for at least this long are drawn as one straight line.
    pub min_straight: f32,
    /// How finely corners and straight stretches are looked for.
    pub simplify: f32,
    /// How far along the line its direction is judged over.
    pub reach: f32,
}

/// The pen-tool path for a centre line `line`, a loop if `closed`.
pub fn fit_stroke(line: &[[f32; 2]], closed: bool, settings: &FitSettings) -> Vec<StrokePoint> {
    let mut points: Vec<P> = Vec::with_capacity(line.len() + 1);
    for p in line {
        let p = [p[0] as f64, p[1] as f64];
        if points.last().map_or(true, |&q: &P| length(sub(p, q)) > 1e-6) {
            points.push(p);
        }
    }
    if closed && points.len() > 1 && length(sub(points[0], points[points.len() - 1])) <= 1e-6 {
        points.pop();
    }
    match points.len() {
        0 => return Vec::new(),
        1 => return vec![StrokePoint::corner(points[0][0] as f32, points[0][1] as f32)],
        2 => return points.iter().map(|p| StrokePoint::corner(p[0] as f32, p[1] as f32)).collect(),
        _ => {}
    }
    let closed = closed && points.len() >= 3;
    let tolerance = (settings.tolerance as f64).max(0.05);
    let reach = ((settings.reach as f64 / STEP).round() as usize).max(2);
    let corner = (settings.corner as f64).to_radians();
    let long = settings.min_straight as f64;
    let simplify = settings.simplify as f64;

    // A loop is opened at its start and the start repeated at the end, so it
    // can be worked through like any other line - started at a corner, or
    // else at a straight stretch, so no curve is cut in two at the start.
    if closed {
        points.push(points[0]);
        let layout = Layout::new(&points, true, simplify, corner, long, reach as f64 * STEP, tolerance);
        let m = layout.kept.len();
        let start = (1..m - 1)
            .find(|&j| layout.corner[j])
            .or_else(|| (0..m - 1).find(|&j| layout.straight[j]))
            .map_or(0, |j| layout.kept[j]);
        if start != 0 {
            points.pop();
            points.rotate_left(start);
            points.push(points[0]);
        }
    }
    let n = points.len();
    let layout = Layout::new(&points, closed, simplify, corner, long, reach as f64 * STEP, tolerance);
    let (kept, is_corner, straight) = (&layout.kept, &layout.corner, &layout.straight);

    // Cut at corners and at the ends of straight stretches. Each section runs
    // from `bounds[s]` to `bounds[s + 1]`.
    let mut bounds = vec![Cut { at: kept[0], corner: is_corner[0] }];
    let mut sections: Vec<Section> = Vec::new();
    for j in 0..kept.len() - 1 {
        let kind = if straight[j] { Section::Straight } else { Section::Curve };
        let end = Cut { at: kept[j + 1], corner: is_corner[j + 1] };
        if kind == Section::Curve && sections.last() == Some(&Section::Curve) && !is_corner[j] {
            // Carries on the curve before it.
            *bounds.last_mut().unwrap() = end;
        } else {
            sections.push(kind);
            bounds.push(end);
        }
    }

    // A loop that is all one curve is split at its furthest point as well,
    // so it has two anchors to shape it by.
    if closed && sections.len() == 1 {
        let far = (1..n - 1)
            .max_by(|&a, &b| length(sub(points[a], points[0])).total_cmp(&length(sub(points[b], points[0]))))
            .unwrap();
        sections.push(sections[0]);
        bounds.insert(1, Cut { at: far, corner: false });
    }

    let direction = |from: usize, to: usize| unit(sub(points[to], points[from])).unwrap_or([1.0, 0.0]);
    // The tangent across a smooth cut, from the line either side of it.
    let across = |at: usize| -> P {
        let r = reach as f64 * STEP;
        unit(sub(walk(&points, closed, at, r, true), walk(&points, closed, at, r, false))).unwrap_or([1.0, 0.0])
    };

    let mut fitted = Fitted::default();
    let count = sections.len();
    for (s, &section) in sections.iter().enumerate() {
        let (start, end) = (bounds[s], bounds[s + 1]);
        let slice = &points[start.at..=end.at];
        let piece = match section {
            Section::Straight => Fitted::one(Piece::Line(slice[0], slice[slice.len() - 1])),
            Section::Curve => {
                let samples = resample(slice);
                // At a smooth cut the curve follows the straight stretch beside it,
                // or the line through the cut; at a corner, only its own points.
                let neighbour = |offset: isize| -> Option<Section> {
                    let k = s as isize + offset;
                    if (0..count as isize).contains(&k) {
                        Some(sections[k as usize])
                    } else if closed {
                        Some(sections[k.rem_euclid(count as isize) as usize])
                    } else {
                        None
                    }
                };
                let t1 = if start.corner {
                    start_tangent(&samples, reach)
                } else if neighbour(-1) == Some(Section::Straight) {
                    let before = if s == 0 { count - 1 } else { s - 1 };
                    let (a, b) = (bounds[before].at, bounds[before + 1].at);
                    direction(a, b)
                } else {
                    across(start.at)
                };
                let t2 = if end.corner {
                    end_tangent(&samples, reach)
                } else if neighbour(1) == Some(Section::Straight) {
                    let after = if s + 1 == count { 0 } else { s + 1 };
                    let (a, b) = (bounds[after].at, bounds[after + 1].at);
                    direction(a, b)
                } else {
                    across(end.at)
                };
                fit_run(&samples, t1, t2, tolerance, reach)
            }
        };
        fitted = if s == 0 { piece } else { fitted.then(piece, !start.corner) };
    }
    let closing_smooth = closed && !bounds[0].corner && {
        let (first, last) = (fitted.pieces[0], fitted.pieces[fitted.pieces.len() - 1]);
        !(first.is_line() && last.is_line())
    };

    anchors(&fitted, closed, closing_smooth)
}

/// The anchors and handles of fitted pieces.
fn anchors(fitted: &Fitted, closed: bool, closing_smooth: bool) -> Vec<StrokePoint> {
    let pieces = &fitted.pieces;
    let count = pieces.len();
    let handle_out = |piece: &Piece| match piece {
        Piece::Cubic(c) => Some([c[1][0] as f32, c[1][1] as f32]),
        Piece::Line(..) => None,
    };
    let handle_in = |piece: &Piece| match piece {
        Piece::Cubic(c) => Some([c[2][0] as f32, c[2][1] as f32]),
        Piece::Line(..) => None,
    };
    let mut out = Vec::with_capacity(count + 1);
    for k in 0..count {
        let at = pieces[k].from();
        let previous = if k > 0 { Some(&pieces[k - 1]) } else if closed { pieces.last() } else { None };
        let smooth = if k > 0 { fitted.joins[k - 1] } else { closing_smooth };
        out.push(StrokePoint {
            x: at[0] as f32,
            y: at[1] as f32,
            handle_in: previous.and_then(handle_in),
            handle_out: handle_out(&pieces[k]),
            smooth,
        });
    }
    if !closed {
        let end = pieces[count - 1].to();
        out.push(StrokePoint {
            x: end[0] as f32,
            y: end[1] as f32,
            handle_in: handle_in(&pieces[count - 1]),
            handle_out: None,
            smooth: false,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(tolerance: f32) -> FitSettings {
        FitSettings { tolerance, corner: 35.0, min_straight: 28.0, simplify: 0.3, reach: 3.5 }
    }

    /// The path the anchors make, as points close together along it.
    fn trace(anchors: &[StrokePoint], closed: bool) -> Vec<P> {
        let n = anchors.len();
        let spans = if closed { n } else { n - 1 };
        let mut out = vec![[anchors[0].x as f64, anchors[0].y as f64]];
        for i in 0..spans {
            let (a, b) = (anchors[i], anchors[(i + 1) % n]);
            let p0 = [a.x as f64, a.y as f64];
            let p3 = [b.x as f64, b.y as f64];
            let c1 = a.handle_out.map_or(p0, |h| [h[0] as f64, h[1] as f64]);
            let c2 = b.handle_in.map_or(p3, |h| [h[0] as f64, h[1] as f64]);
            for s in 1..=100 {
                out.push(bezier(&[p0, c1, c2, p3], s as f64 / 100.0));
            }
        }
        out
    }

    fn nearest(p: P, path: &[P]) -> f64 {
        path.windows(2).map(|pair| distance_to_segment(p, pair[0], pair[1])).fold(f64::MAX, f64::min)
    }

    /// Every point of the line within `tolerance` of the path, and the path of the line.
    fn assert_follows(line: &[[f32; 2]], anchors: &[StrokePoint], closed: bool, tolerance: f64) {
        let mut original: Vec<P> = line.iter().map(|p| [p[0] as f64, p[1] as f64]).collect();
        if closed {
            original.push(original[0]);
        }
        let path = trace(anchors, closed);
        for &p in &original {
            let d = nearest(p, &path);
            assert!(d <= tolerance * 1.05, "line point {p:?} is {d} off the path {anchors:?}");
        }
        for &p in &path {
            let d = nearest(p, &original);
            assert!(d <= tolerance * 1.05, "path point {p:?} is {d} off the line {anchors:?}");
        }
    }

    fn arc(centre: [f32; 2], radius: f32, from: f32, to: f32, steps: usize) -> Vec<[f32; 2]> {
        (0..=steps)
            .map(|i| {
                let a = from + (to - from) * i as f32 / steps as f32;
                [centre[0] + radius * a.cos(), centre[1] + radius * a.sin()]
            })
            .collect()
    }

    #[test]
    fn a_wobbly_straight_line_is_one_straight_line() {
        let line: Vec<[f32; 2]> = (0..=60).map(|i| [i as f32, 10.0 + if i % 2 == 0 { 0.3 } else { -0.3 }]).collect();
        let anchors = fit_stroke(&line, false, &settings(1.0));
        assert_eq!(anchors.len(), 2, "{anchors:?}");
        assert!(anchors.iter().all(|a| a.handle_in.is_none() && a.handle_out.is_none()), "{anchors:?}");
    }

    #[test]
    fn a_quarter_circle_is_one_curve() {
        let line = arc([0.0, 0.0], 40.0, 0.0, std::f32::consts::FRAC_PI_2, 120);
        let anchors = fit_stroke(&line, false, &settings(0.5));
        assert_eq!(anchors.len(), 2, "{anchors:?}");
        assert!(anchors[0].handle_out.is_some() && anchors[1].handle_in.is_some());
        assert_follows(&line, &anchors, false, 0.5);
    }

    #[test]
    fn a_circle_is_a_few_smooth_anchors() {
        let mut line = arc([60.0, 60.0], 40.0, 0.0, std::f32::consts::TAU, 400);
        line.pop();
        let anchors = fit_stroke(&line, true, &settings(0.5));
        assert!((2..=4).contains(&anchors.len()), "{anchors:?}");
        assert!(anchors.iter().all(|a| a.smooth && a.handle_in.is_some() && a.handle_out.is_some()), "{anchors:?}");
        assert_follows(&line, &anchors, true, 0.5);
        // Smooth means the handles either side of an anchor are in line.
        for a in &anchors {
            let (i, o) = (a.handle_in.unwrap(), a.handle_out.unwrap());
            let back = [a.x - i[0], a.y - i[1]];
            let on = [o[0] - a.x, o[1] - a.y];
            let cos = (back[0] * on[0] + back[1] * on[1]) / (back[0].hypot(back[1]) * on[0].hypot(on[1]));
            assert!(cos > 0.999, "{a:?}");
        }
    }

    #[test]
    fn an_l_is_two_straight_lines_meeting_at_a_corner() {
        let mut line: Vec<[f32; 2]> = (0..=40).map(|i| [10.0, i as f32]).collect();
        line.extend((1..=30).map(|i| [10.0 + i as f32, 40.0]));
        let anchors = fit_stroke(&line, false, &settings(0.5));
        assert_eq!(anchors.len(), 3, "{anchors:?}");
        assert!(!anchors[1].smooth && (anchors[1].x - 10.0).abs() < 0.01 && (anchors[1].y - 40.0).abs() < 0.01);
        assert!(anchors.iter().all(|a| a.handle_in.is_none() && a.handle_out.is_none()), "{anchors:?}");
    }

    #[test]
    fn a_stem_running_into_an_arch_stays_straight_and_bends_smoothly() {
        // Up a stem, then over a half circle: an n's first stroke.
        let mut line: Vec<[f32; 2]> = (0..=50).rev().map(|i| [0.0, 30.0 + i as f32]).collect();
        line.extend(arc([20.0, 30.0], 20.0, std::f32::consts::PI, std::f32::consts::TAU, 100).into_iter().skip(1));
        let anchors = fit_stroke(&line, false, &settings(0.5));
        assert_follows(&line, &anchors, false, 0.5);
        assert!(anchors.len() <= 4, "{anchors:?}");
        // The stem is one straight line, and the curve leaves its top in line with it.
        assert!(anchors[0].handle_out.is_none(), "{anchors:?}");
        let (bottom, top) = (anchors[0], anchors[1]);
        assert!((top.y - 30.0).abs() < 1.5 && top.x.abs() < 0.5 && top.smooth, "{anchors:?}");
        let out = top.handle_out.expect("a handle into the arch");
        let (stem, handle) = ([top.x - bottom.x, top.y - bottom.y], [out[0] - top.x, out[1] - top.y]);
        let cross = (stem[0] * handle[1] - stem[1] * handle[0]) / (stem[0].hypot(stem[1]) * handle[0].hypot(handle[1]));
        assert!(cross.abs() < 1e-4 && handle[1] < 0.0, "{anchors:?}");
    }

    #[test]
    fn an_s_bend_is_a_few_curves() {
        let mut line = arc([0.0, 20.0], 20.0, -std::f32::consts::FRAC_PI_2, std::f32::consts::FRAC_PI_2, 100);
        let second = arc([0.0, 60.0], 20.0, -std::f32::consts::FRAC_PI_2, std::f32::consts::FRAC_PI_2, 100);
        // Swings the other way round the second circle.
        line.extend(second.iter().map(|p| [-p[0], p[1]]).skip(1));
        let anchors = fit_stroke(&line, false, &settings(0.5));
        assert_follows(&line, &anchors, false, 0.5);
        assert!(anchors.len() <= 5, "{anchors:?}");
        assert!(anchors[1..anchors.len() - 1].iter().all(|a| a.smooth), "{anchors:?}");
    }

    #[test]
    fn a_looser_tolerance_takes_fewer_anchors() {
        let line: Vec<[f32; 2]> = (0..=200).map(|i| {
            let x = i as f32 * 0.5;
            [x, 10.0 * (x / 12.0).sin()]
        }).collect();
        let tight = fit_stroke(&line, false, &settings(0.1));
        let loose = fit_stroke(&line, false, &settings(1.0));
        assert!(loose.len() < tight.len(), "{} vs {}", loose.len(), tight.len());
        assert_follows(&line, &tight, false, 0.1);
        assert_follows(&line, &loose, false, 1.0);
    }

    #[test]
    fn a_rounded_square_keeps_its_straight_sides() {
        let mut line = Vec::new();
        let r = 10.0;
        for (corner, start) in [([60.0, 20.0], -90.0f32), ([60.0, 60.0], 0.0), ([20.0, 60.0], 90.0), ([20.0, 20.0], 180.0)] {
            line.extend(arc(corner, r, start.to_radians(), (start + 90.0).to_radians(), 30));
        }
        let anchors = fit_stroke(&line, true, &settings(0.3));
        assert_follows(&line, &anchors, true, 0.3);
        assert!(anchors.len() <= 12, "{anchors:?}");
    }

    #[test]
    fn two_points_are_a_straight_line() {
        let anchors = fit_stroke(&[[0.0, 0.0], [5.0, 0.0]], false, &settings(0.5));
        assert_eq!(anchors, vec![StrokePoint::corner(0.0, 0.0), StrokePoint::corner(5.0, 0.0)]);
    }
}
