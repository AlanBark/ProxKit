//! From a word's letters to pen strokes along their centre lines.
//!
//! Each letter's outline is traced (Suzuki-Abe border following, as OpenCV's
//! `findContours`) and handed to the `centerline` crate, which finds its
//! medial axis - the line running everywhere midway between the outline's
//! sides - from a segment Voronoi diagram of the outline (boostvoronoi). The
//! spikes a Voronoi diagram sends into every corner of the outline are
//! filtered out by the angle they make with the outline that made them.
//!
//! The medial axis still branches into the corners of square stroke ends,
//! which a pen should not draw. Those branches are pruned as by the scale axis
//! transform (Giesen et al., "The Scale Axis Transform", 2009): a branch is
//! dropped when every disc along it - each point's distance to the outline -
//! fits inside its junction's disc grown `settings.scale_axis` times. A
//! serif sticks out further than that and stays.

use std::collections::{BTreeMap, HashMap};

use boostvoronoi::prelude::Line;
use centerline::Centerline;
use vector_traits::glam::DVec3;

use super::mask::{components, Bitmap, Component};
use super::settings::Settings;

/// A point on a stroke, in the bitmap's pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StrokePoint {
    pub x: f32,
    pub y: f32,
    /// Whether the stroke curves through here, rather than turning a corner.
    pub smooth: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub points: Vec<StrokePoint>,
    /// Whether the last point joins back to the first.
    pub closed: bool,
}

type Vec2 = [f32; 2];

/// The Voronoi diagram takes whole numbers, so outlines are put on a grid of
/// this many steps to a pixel.
const GRID: f32 = 16.0;

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}

fn length(v: Vec2) -> f32 {
    v[0].hypot(v[1])
}

fn distance_to_segment(p: Vec2, a: Vec2, b: Vec2) -> f32 {
    let ab = sub(b, a);
    let len2 = ab[0] * ab[0] + ab[1] * ab[1];
    if len2 == 0.0 {
        return length(sub(p, a));
    }
    let t = (((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / len2).clamp(0.0, 1.0);
    length(sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]))
}

/// Ramer-Douglas-Peucker: the points to keep so the rest stay within
/// `tolerance` of the lines between them. Keeps the first and last.
fn simplify(points: &[Vec2], tolerance: f32) -> Vec<Vec2> {
    fn mark(points: &[Vec2], from: usize, to: usize, tolerance: f32, keep: &mut [bool]) {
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
            keep[far] = true;
            mark(points, from, far, tolerance, keep);
            mark(points, far, to, tolerance, keep);
        }
    }
    if points.len() < 3 {
        return points.to_vec();
    }
    let last = points.len() - 1;
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[last] = true;
    mark(points, 0, last, tolerance, &mut keep);
    (0..points.len()).filter(|&i| keep[i]).map(|i| points[i]).collect()
}

/// `simplify` for a closed loop: split at the point furthest from its start.
fn simplify_loop(points: &[Vec2], tolerance: f32) -> Vec<Vec2> {
    let n = points.len();
    if n < 4 {
        return points.to_vec();
    }
    let far = (1..n)
        .max_by(|&a, &b| length(sub(points[a], points[0])).total_cmp(&length(sub(points[b], points[0]))))
        .unwrap_or(0);
    let mut out = simplify(&points[..=far], tolerance);
    let mut back = points[far..].to_vec();
    back.push(points[0]);
    let back = simplify(&back, tolerance);
    out.pop();
    out.extend_from_slice(&back[..back.len() - 1]);
    out
}

/// The outlines of one letter - its outside and any holes - as closed loops
/// along the edges between its pixels and the background, in whole pixels.
///
/// Edges between pixels, rather than through the centres of its edge pixels,
/// so no two outlines ever overlap where a stroke is a pixel thin: the
/// Voronoi diagram needs outlines that never cross or overlap. Where two of
/// its pixels touch only at a corner, a pixel is filled in first, so no
/// outline touches itself or another either.
fn outlines(letter: &Component) -> Vec<Vec<[i32; 2]>> {
    let left = letter.pixels.iter().map(|p| p.0).min().unwrap_or(0);
    let top = letter.pixels.iter().map(|p| p.1).min().unwrap_or(0);
    let right = letter.pixels.iter().map(|p| p.0).max().unwrap_or(0);
    let bottom = letter.pixels.iter().map(|p| p.1).max().unwrap_or(0);
    // A pixel of room all round, for corners to be filled in at the edge.
    let (width, height) = (right - left + 3, bottom - top + 3);
    let mut ink = Bitmap::new(width, height);
    for &(x, y) in &letter.pixels {
        ink.set(x - left + 1, y - top + 1, true);
    }
    loop {
        let mut filled = false;
        for y in 0..height as i64 - 1 {
            for x in 0..width as i64 - 1 {
                let (a, b, c, d) = (ink.get(x, y), ink.get(x + 1, y), ink.get(x, y + 1), ink.get(x + 1, y + 1));
                if a && d && !b && !c {
                    ink.set(x as usize + 1, y as usize, true);
                    filled = true;
                } else if b && c && !a && !d {
                    ink.set(x as usize, y as usize, true);
                    filled = true;
                }
            }
        }
        if !filled {
            break;
        }
    }

    // Each edge between ink and background, directed with the ink on its left.
    // Ordered, so each outline starts from the same corner every time.
    let mut next: BTreeMap<[i32; 2], [i32; 2]> = BTreeMap::new();
    for (x, y) in ink.ink() {
        let (x, y) = (x as i32, y as i32);
        let (xi, yi) = (x as i64, y as i64);
        if !ink.get(xi, yi - 1) {
            next.insert([x + 1, y], [x, y]);
        }
        if !ink.get(xi, yi + 1) {
            next.insert([x, y + 1], [x + 1, y + 1]);
        }
        if !ink.get(xi - 1, yi) {
            next.insert([x, y], [x, y + 1]);
        }
        if !ink.get(xi + 1, yi) {
            next.insert([x + 1, y + 1], [x + 1, y]);
        }
    }
    let (dx, dy) = (left as i32 - 1, top as i32 - 1);
    let mut loops = Vec::new();
    while let Some(&start) = next.keys().next() {
        let mut corners = vec![start];
        let mut at = start;
        while let Some(to) = next.remove(&at) {
            if to == start {
                break;
            }
            corners.push(to);
            at = to;
        }
        // Only the corners where it turns.
        let n = corners.len();
        let turning: Vec<[i32; 2]> = (0..n)
            .filter(|&i| {
                let (a, b, c) = (corners[(i + n - 1) % n], corners[i], corners[(i + 1) % n]);
                (b[0] - a[0]) * (c[1] - b[1]) != (b[1] - a[1]) * (c[0] - b[0])
            })
            .map(|i| [corners[i][0] + dx, corners[i][1] + dy])
            .collect();
        if turning.len() >= 3 {
            loops.push(turning);
        }
    }
    loops
}

/// The outlines' edges on the Voronoi diagram's grid: simplified to
/// `tolerance` pixels where that leaves no two of them crossing, and exact.
fn outline_segments(loops: &[Vec<[i32; 2]>], tolerance: f32) -> (Vec<[i32; 4]>, Vec<[i32; 4]>) {
    let on_grid = |p: Vec2| [(p[0] * GRID).round() as i32, (p[1] * GRID).round() as i32];
    let segments_of = |loops: &[Vec<Vec2>]| -> Vec<[i32; 4]> {
        let mut segments = Vec::new();
        for outline in loops {
            for i in 0..outline.len() {
                let (a, b) = (on_grid(outline[i]), on_grid(outline[(i + 1) % outline.len()]));
                if a != b {
                    segments.push([a[0], a[1], b[0], b[1]]);
                }
            }
        }
        segments
    };
    let exact: Vec<Vec<Vec2>> = loops
        .iter()
        .map(|outline| outline.iter().map(|p| [p[0] as f32, p[1] as f32]).collect())
        .collect();
    let simplified: Vec<Vec<Vec2>> = exact.iter().map(|outline| simplify_loop(outline, tolerance)).collect();
    let segments = segments_of(&simplified);
    let exact = segments_of(&exact);
    if simplified.iter().all(|outline| outline.len() >= 3) && !any_crossing(&segments) {
        (segments, exact)
    } else {
        (exact.clone(), exact)
    }
}

/// Whether any two segments cross, overlap or touch other than end to end.
fn any_crossing(segments: &[[i32; 4]]) -> bool {
    let orient = |a: [i64; 2], b: [i64; 2], c: [i64; 2]| ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).signum();
    let on = |a: [i64; 2], b: [i64; 2], p: [i64; 2]| {
        p[0] >= a[0].min(b[0]) && p[0] <= a[0].max(b[0]) && p[1] >= a[1].min(b[1]) && p[1] <= a[1].max(b[1])
    };
    let ends = |s: &[i32; 4]| ([s[0] as i64, s[1] as i64], [s[2] as i64, s[3] as i64]);
    for i in 0..segments.len() {
        let (a, b) = ends(&segments[i]);
        for other in &segments[i + 1..] {
            let (c, d) = ends(other);
            let shared = [a, b].iter().filter(|p| **p == c || **p == d).count();
            if shared == 2 {
                return true;
            }
            let (o1, o2, o3, o4) = (orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b));
            if shared == 1 {
                // Joined end to end: only a problem if they double back over each other.
                if o1 == 0 && o2 == 0 {
                    let (far_ab, far_cd) = (if a == c || a == d { b } else { a }, if c == a || c == b { d } else { c });
                    if on(a, b, far_cd) || on(c, d, far_ab) {
                        return true;
                    }
                }
                continue;
            }
            if o1 != o2 && o3 != o4 {
                return true;
            }
            if (o1 == 0 && on(a, b, c)) || (o2 == 0 && on(a, b, d)) || (o3 == 0 && on(c, d, a)) || (o4 == 0 && on(c, d, b)) {
                return true;
            }
        }
    }
    false
}

/// A point on the medial axis, and its distance to the outline - the
/// stroke's half-width there.
type AxisPoint = [f32; 3];

/// The medial axis of a letter with these outline segments, as polylines.
/// None if the Voronoi diagram could not be made of them - or if making it
/// failed outright, which skips the one letter rather than the whole card.
///
/// Worked in 64-bit floats, as Boost's own Voronoi is, with the letter moved
/// to the grid's origin: discretising a Voronoi edge that curves round a
/// corner close to another edge's line can otherwise lose so much precision
/// that it never finishes.
fn medial_axis(segments: Vec<[i32; 4]>, settings: &Settings) -> Option<Vec<Vec<AxisPoint>>> {
    if segments.len() < 3 {
        return None;
    }
    let left = segments.iter().map(|s| s[0].min(s[2])).min()?;
    let top = segments.iter().map(|s| s[1].min(s[3])).min()?;
    let segments: Vec<Line<i32>> = segments
        .into_iter()
        .map(|s| Line::from([s[0] - left, s[1] - top, s[2] - left, s[3] - top]))
        .collect();
    let (spike_filter, simplify_by) = (settings.spike_filter as f64, (settings.centreline_tolerance * GRID) as f64);
    let centerline = std::panic::catch_unwind(move || {
        let mut centerline = Centerline::<i32, DVec3>::with_segments(segments);
        centerline.build_voronoi().ok()?;
        centerline.calculate_centerline(spike_filter, simplify_by, None).ok()?;
        Some(centerline)
    })
    .ok()??;
    // The crate gives the distance to the outline as a negative height.
    let to_pixels = |v: &DVec3| {
        [((v.x + left as f64) / GRID as f64) as f32, ((v.y + top as f64) / GRID as f64) as f32, (v.z.abs() / GRID as f64) as f32]
    };
    let mut lines: Vec<Vec<AxisPoint>> = centerline
        .line_strings
        .unwrap_or_default()
        .iter()
        .map(|string| string.iter().map(to_pixels).collect())
        .collect();
    lines.extend(centerline.lines.unwrap_or_default().iter().map(|line| vec![to_pixels(&line.start), to_pixels(&line.end)]));
    Some(lines.into_iter().filter(|line: &Vec<AxisPoint>| line.len() >= 2).collect())
}

/// The medial axis as a graph: its points, each once, and which join which.
struct Axis {
    points: Vec<AxisPoint>,
    links: Vec<Vec<usize>>,
}

impl Axis {
    /// The axis made of these polylines, leaving out any stretch whose middle
    /// is not `inside` the letter. The Voronoi diagram runs through a letter's
    /// holes - the inside of an o - as well as its ink; a centre line only
    /// runs through ink.
    fn new(lines: &[Vec<AxisPoint>], inside: impl Fn(Vec2) -> bool) -> Axis {
        let mut axis = Axis { points: Vec::new(), links: Vec::new() };
        // Polylines share their end points; points this close are one.
        let mut index: HashMap<(i64, i64), usize> = HashMap::new();
        for line in lines {
            let mut previous: Option<usize> = None;
            for &point in line {
                let key = ((point[0] * 100.0).round() as i64, (point[1] * 100.0).round() as i64);
                let at = *index.entry(key).or_insert_with(|| {
                    axis.points.push(point);
                    axis.links.push(Vec::new());
                    axis.points.len() - 1
                });
                if let Some(before) = previous.filter(|&before| before != at) {
                    let (a, b) = (axis.points[before], axis.points[at]);
                    if inside([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]) && !axis.links[before].contains(&at) {
                        axis.links[before].push(at);
                        axis.links[at].push(before);
                    }
                }
                previous = Some(at);
            }
        }
        axis
    }

    fn unlink(&mut self, a: usize, b: usize) {
        self.links[a].retain(|&n| n != b);
        self.links[b].retain(|&n| n != a);
    }

    /// From a dead end along the axis to the first junction, if it reaches one.
    fn branch(&self, end: usize) -> Option<Vec<usize>> {
        let mut path = vec![end];
        let mut previous = end;
        let mut current = *self.links[end].first()?;
        loop {
            path.push(current);
            match self.links[current].len() {
                2 => {
                    let next = self.links[current].iter().copied().find(|&n| n != previous)?;
                    previous = current;
                    current = next;
                    if current == end {
                        return None;
                    }
                }
                1 => return None,
                _ => return Some(path),
            }
        }
    }

    /// Drops the branches the scale axis transform would: those whose every
    /// disc fits inside their junction's disc grown `scale` times. Every
    /// branch is judged before any goes, so the two prongs into a square
    /// end's corners go together rather than one leaving the other looking
    /// like part of the stroke.
    fn prune(&mut self, scale: f32) {
        loop {
            let doomed: Vec<Vec<usize>> = (0..self.points.len())
                .filter(|&end| self.links[end].len() == 1)
                .filter_map(|end| self.branch(end))
                .filter(|path| {
                    let junction = self.points[*path.last().unwrap()];
                    path[..path.len() - 1].iter().all(|&i| {
                        let p = self.points[i];
                        length(sub([p[0], p[1]], [junction[0], junction[1]])) + p[2] <= scale * junction[2]
                    })
                })
                .collect();
            if doomed.is_empty() {
                break;
            }
            for path in doomed {
                for pair in path.windows(2) {
                    self.unlink(pair[0], pair[1]);
                }
            }
        }
    }

    /// Which way the axis leaves `junction` towards `neighbour`, looking along
    /// it about as far as the junction's own disc reaches.
    fn heading(&self, junction: usize, neighbour: usize) -> Vec2 {
        let origin = [self.points[junction][0], self.points[junction][1]];
        let reach = 2.0 * self.points[junction][2].max(1.0);
        let (mut previous, mut current) = (junction, neighbour);
        loop {
            let here = [self.points[current][0], self.points[current][1]];
            if length(sub(here, origin)) >= reach || self.links[current].len() != 2 {
                let d = sub(here, origin);
                let l = length(d).max(f32::EPSILON);
                return [d[0] / l, d[1] / l];
            }
            let Some(next) = self.links[current].iter().copied().find(|&n| n != previous) else {
                return [0.0, 0.0];
            };
            previous = current;
            current = next;
        }
    }

    /// At each junction, pairs the branches that carry straight on through it
    /// - within `straight_through` degrees of opposite - most nearly straight
    /// first, so a T's bar or a stem passing its serifs is drawn as one stroke.
    fn straight_through(&self, straight_through: f32) -> HashMap<(usize, usize), usize> {
        let limit = -straight_through.to_radians().cos();
        let mut partner = HashMap::new();
        for junction in 0..self.points.len() {
            let around = &self.links[junction];
            if around.len() < 3 {
                continue;
            }
            let headings: Vec<Vec2> = around.iter().map(|&n| self.heading(junction, n)).collect();
            let mut pairs = Vec::new();
            for i in 0..around.len() {
                for j in i + 1..around.len() {
                    let d = headings[i][0] * headings[j][0] + headings[i][1] * headings[j][1];
                    if d <= limit {
                        pairs.push((d, around[i], around[j]));
                    }
                }
            }
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, a, b) in pairs {
                if !partner.contains_key(&(junction, a)) && !partner.contains_key(&(junction, b)) {
                    partner.insert((junction, a), b);
                    partner.insert((junction, b), a);
                }
            }
        }
        partner
    }

    /// The axis as strokes: polylines from end to end, carrying straight on
    /// through junctions, and loops.
    fn polylines(&self, straight_through: f32) -> Vec<AxisLine> {
        let partner = self.straight_through(straight_through);
        let flat = |i: usize| self.points[i];
        let edge = |a: usize, b: usize| (a.min(b), a.max(b));
        let mut used: std::collections::HashSet<(usize, usize)> = std::collections::HashSet::new();
        // Where the line goes on to after arriving at `current` from `previous`.
        let onward = |previous: usize, current: usize| -> Option<usize> {
            match self.links[current].len() {
                2 => self.links[current].iter().copied().find(|&n| n != previous),
                0 | 1 => None,
                _ => partner.get(&(current, previous)).copied(),
            }
        };
        let walk = |start: usize, first: usize, used: &mut std::collections::HashSet<(usize, usize)>| {
            let mut line = vec![flat(start)];
            let (mut previous, mut current) = (start, first);
            used.insert(edge(start, first));
            loop {
                line.push(flat(current));
                match onward(previous, current) {
                    Some(next) if used.insert(edge(current, next)) => {
                        previous = current;
                        current = next;
                    }
                    _ => break,
                }
            }
            let closed = line.len() > 3 && line[0] == *line.last().unwrap();
            if closed {
                line.pop();
            }
            // Dead ends are the tips of strokes; other ends meet another stroke.
            let free = [self.links[start].len() == 1, !closed && self.links[current].len() == 1];
            AxisLine { points: line, closed, free }
        };

        let mut found = Vec::new();
        // From every end, and every branch nothing carries on into.
        for start in 0..self.points.len() {
            let degree = self.links[start].len();
            if degree == 2 || degree == 0 {
                continue;
            }
            for &first in &self.links[start] {
                let free = degree == 1 || !partner.contains_key(&(start, first));
                if free && !used.contains(&edge(start, first)) {
                    found.push(walk(start, first, &mut used));
                }
            }
        }
        // What is left goes round in circles.
        for start in 0..self.points.len() {
            for &first in &self.links[start] {
                if !used.contains(&edge(start, first)) {
                    found.push(walk(start, first, &mut used));
                }
            }
        }
        found
    }
}

/// A stroke along the medial axis, with the stroke's half-width at each point.
#[derive(Debug, Clone, PartialEq)]
struct AxisLine {
    points: Vec<AxisPoint>,
    closed: bool,
    /// Whether each end is the tip of a stroke, rather than where it meets another.
    free: [bool; 2],
}

/// How far along `points`, from the first - a stroke's tip - the pen's line
/// should start, for a ballpoint whose ink is `pen` in radius on letters whose
/// strokes are usually `usual` in half-width.
///
/// The pen lays a round dot of ink. Two things stop the line short of the tip:
///
/// - the dot's round end must not run past the letter's end. The letter ends
///   the tip's half-width past the tip of its centre line - nothing past it,
///   at a point - so the line stops that much less than the dot's radius
///   back. On a serif coming to a point: half a pen's width before the point.
/// - the line should not run on down a sliver far thinner than its ink, so it
///   also stops where the letter is narrower than half the pen's line - or
///   than half the letter's own usual width, for small text whose strokes are
///   all thinner than the pen.
fn pen_start(points: &[AxisPoint], pen: f32, usual: f32) -> f32 {
    let overshoot = (pen - points[0][2]).max(0.0);
    let thinnest = 0.5 * pen.min(usual);
    let mut travelled = 0.0;
    let mut sliver = 0.0;
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let step = length(sub([b[0], b[1]], [a[0], a[1]]));
        if a[2] >= thinnest {
            sliver = travelled;
            break;
        }
        if b[2] >= thinnest {
            sliver = travelled + step * (thinnest - a[2]) / (b[2] - a[2]);
            break;
        }
        travelled += step;
    }
    overshoot.max(sliver)
}

/// `points` from `distance` along them on.
fn from_distance(points: &[AxisPoint], distance: f32) -> Vec<AxisPoint> {
    let mut travelled = 0.0;
    for (i, pair) in points.windows(2).enumerate() {
        let (a, b) = (pair[0], pair[1]);
        let step = length(sub([b[0], b[1]], [a[0], a[1]]));
        if travelled + step > distance {
            let t = ((distance - travelled) / step).clamp(0.0, 1.0);
            let start = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
            let mut rest = vec![start];
            rest.extend_from_slice(&points[i + 1..]);
            return rest;
        }
        travelled += step;
    }
    points[points.len() - 1..].to_vec()
}

/// A line with its tips shortened for a pen whose ink is `pen` in radius, on
/// letters whose strokes are usually `usual` in half-width; see `pen_start`.
/// None if nothing is left of it: a serif tick the pen's ink from its stem
/// already covers. A stroke with tips at both ends - a hyphen, a comma -
/// keeps at least its middle fifth.
fn trim_for_pen(line: AxisLine, pen: f32, usual: f32) -> Option<Vec<AxisPoint>> {
    if line.closed || pen <= 0.0 || (!line.free[0] && !line.free[1]) {
        return Some(line.points);
    }
    let total: f32 = line.points.windows(2).map(|p| length(sub([p[1][0], p[1][1]], [p[0][0], p[0][1]]))).sum();
    let both = line.free[0] && line.free[1];
    let most = if both { 0.4 * total } else { total };
    let mut points = line.points;
    for (end, free) in line.free.into_iter().enumerate() {
        if !free {
            continue;
        }
        if end == 1 {
            points.reverse();
        }
        let cut = pen_start(&points, pen, usual).min(most);
        if !both && cut >= total - 1e-3 {
            return None;
        }
        points = from_distance(&points, cut);
        if end == 1 {
            points.reverse();
        }
    }
    (points.len() >= 2).then_some(points)
}

/// The editor's points for a centre line: a corner at each end, wherever it
/// turns by `settings.corner` or more, and at both ends of every straight
/// stretch longer than `settings.min_straight` stroke widths - so straight
/// parts are drawn straight. The rest are curve points.
fn editor_points(line: &[Vec2], closed: bool, w: f32, settings: &Settings) -> Vec<StrokePoint> {
    let n = line.len();
    let corner = settings.corner.to_radians();
    let long = settings.min_straight * w;
    let at = |i: i64| -> Option<Vec2> {
        if closed {
            Some(line[i.rem_euclid(n as i64) as usize])
        } else {
            (0..n as i64).contains(&i).then(|| line[i as usize])
        }
    };
    (0..n)
        .map(|i| {
            let here = line[i];
            let (before, after) = (at(i as i64 - 1), at(i as i64 + 1));
            let smooth = match (before, after) {
                (Some(before), Some(after)) if n >= 3 => {
                    let (incoming, outgoing) = (sub(here, before), sub(after, here));
                    let turn = (incoming[0] * outgoing[1] - incoming[1] * outgoing[0])
                        .atan2(incoming[0] * outgoing[0] + incoming[1] * outgoing[1])
                        .abs();
                    turn < corner && length(incoming) < long && length(outgoing) < long
                }
                _ => false,
            };
            StrokePoint { x: here[0], y: here[1], smooth }
        })
        .collect()
}

/// The centre-line strokes of the letters in `ink`, whose strokes are about
/// `stroke_width` pixels wide, for a pen whose ink is `pen_radius` pixels in
/// radius - see `trim_for_pen`.
pub fn strokes(ink: &Bitmap, stroke_width: f32, settings: &Settings, pen_radius: f32) -> Vec<Stroke> {
    let w = stroke_width.max(1.0);
    let mut found = Vec::new();
    for letter in components(ink, true) {
        let (simplified, exact) = outline_segments(&outlines(&letter), settings.outline_tolerance);
        // Should the diagram fail on the simplified outline, the exact one -
        // all level and upright edges on whole pixels - is the safest to retry with.
        let traced = medial_axis(simplified, settings)
            .or_else(|| medial_axis(exact, settings))
            .unwrap_or_default();
        let ink_at = |[x, y]: Vec2| ink.get(x.floor() as i64, y.floor() as i64);
        let mut axis = Axis::new(&traced, ink_at);
        axis.prune(settings.scale_axis);
        let tolerance = settings.centreline_tolerance;
        let mut letter_strokes: Vec<Stroke> = axis
            .polylines(settings.straight_through)
            .into_iter()
            .filter_map(|line| {
                let closed = line.closed;
                let points = trim_for_pen(line, pen_radius, 0.5 * w)?;
                let flat: Vec<Vec2> = points.iter().map(|p| [p[0], p[1]]).collect();
                let flat = if closed { simplify_loop(&flat, tolerance) } else { simplify(&flat, tolerance) };
                Some(Stroke { closed: closed && flat.len() >= 3, points: editor_points(&flat, closed, w, settings) })
            })
            .filter(|stroke| stroke.points.len() >= 2)
            .collect();

        // A dot - a full stop, the dot of an i, a bullet - is a blob, not a
        // stroke: its centre line, if anything is left of it, is far shorter
        // than it is wide. The pen gets a dash across its middle instead.
        let xs = letter.pixels.iter().map(|p| p.0 as f32);
        let ys = letter.pixels.iter().map(|p| p.1 as f32);
        let width = xs.clone().fold(f32::MIN, f32::max) - xs.fold(f32::MAX, f32::min) + 1.0;
        let height = ys.clone().fold(f32::MIN, f32::max) - ys.fold(f32::MAX, f32::min) + 1.0;
        let reach: f32 = letter_strokes
            .iter()
            .map(|s| s.points.windows(2).map(|p| length(sub([p[1].x, p[1].y], [p[0].x, p[0].y]))).sum::<f32>())
            .sum();
        if reach < 0.5 * width.max(height) {
            let [cx, cy] = letter.centre();
            let half = (0.25 * width.min(height)).max(0.5);
            letter_strokes = vec![Stroke {
                points: vec![
                    StrokePoint { x: cx - half, y: cy, smooth: false },
                    StrokePoint { x: cx + half, y: cy, smooth: false },
                ],
                closed: false,
            }];
        }
        found.extend(letter_strokes);
    }
    found.sort_by(|a, b| {
        let left = |s: &Stroke| s.points.iter().map(|p| p.x).fold(f32::MAX, f32::min);
        left(a).total_cmp(&left(b))
    });
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A bitmap with ink where `paint` says, `width` by `height`.
    fn draw(width: usize, height: usize, paint: impl Fn(i64, i64) -> bool) -> Bitmap {
        let mut bitmap = Bitmap::new(width, height);
        for y in 0..height {
            for x in 0..width {
                if paint(x as i64, y as i64) {
                    bitmap.set(x, y, true);
                }
            }
        }
        bitmap
    }

    fn bar(x0: i64, x1: i64, y0: i64, y1: i64) -> impl Fn(i64, i64) -> bool {
        move |x, y| (x0..x1).contains(&x) && (y0..y1).contains(&y)
    }

    fn trace(bitmap: &Bitmap, w: f32) -> Vec<Stroke> {
        strokes(bitmap, w, &Settings::default(), 0.0)
    }

    fn span(stroke: &Stroke, axis: usize) -> f32 {
        let values: Vec<f32> = stroke.points.iter().map(|p| if axis == 0 { p.x } else { p.y }).collect();
        values.iter().copied().fold(f32::MIN, f32::max) - values.iter().copied().fold(f32::MAX, f32::min)
    }

    #[test]
    fn a_bar_is_one_straight_stroke_down_its_middle() {
        let found = trace(&draw(80, 30, bar(5, 75, 8, 22)), 14.0);
        assert_eq!(found.len(), 1, "{found:?}");
        let stroke = &found[0];
        assert!(span(stroke, 0) > 50.0, "{stroke:?}");
        assert!(stroke.points.iter().all(|p| (p.y - 15.0).abs() < 1.0 && !p.smooth), "{stroke:?}");
    }

    #[test]
    fn a_ring_is_one_closed_stroke_of_curve_points_midway_round_it() {
        let ring = |x: i64, y: i64| {
            let d = ((x as f32 + 0.5 - 60.0).powi(2) + (y as f32 + 0.5 - 60.0).powi(2)).sqrt();
            (38.0..52.0).contains(&d)
        };
        let found = trace(&draw(120, 120, ring), 14.0);
        assert_eq!(found.len(), 1, "{found:?}");
        let stroke = &found[0];
        assert!(stroke.closed, "{stroke:?}");
        assert!(stroke.points.iter().all(|p| p.smooth), "{stroke:?}");
        for p in &stroke.points {
            let r = ((p.x - 60.0).powi(2) + (p.y - 60.0).powi(2)).sqrt();
            assert!((44.0..46.0).contains(&r), "{r}");
        }
    }

    #[test]
    fn nothing_is_traced_through_a_letters_hole() {
        // A thick o with a small hole: the Voronoi diagram runs through the hole too.
        let o = |x: i64, y: i64| {
            let d = ((x as f32 + 0.5 - 50.0).powi(2) + (y as f32 + 0.5 - 50.0).powi(2)).sqrt();
            (8.0..40.0).contains(&d)
        };
        let found = trace(&draw(100, 100, o), 30.0);
        for p in found.iter().flat_map(|s| &s.points) {
            let r = ((p.x - 50.0).powi(2) + (p.y - 50.0).powi(2)).sqrt();
            assert!(r > 15.0, "{found:?}");
        }
    }

    #[test]
    fn an_l_turns_a_corner() {
        let l = |x, y| bar(10, 24, 5, 90)(x, y) || bar(10, 80, 76, 90)(x, y);
        let found = trace(&draw(100, 100, l), 14.0);
        let points: Vec<&StrokePoint> = found.iter().flat_map(|s| &s.points).collect();
        assert!(points.iter().any(|p| p.x < 25.0 && p.y < 20.0), "{found:?}");
        assert!(points.iter().any(|p| p.x > 65.0 && p.y > 75.0), "{found:?}");
        // Straight down the stem and along the foot.
        assert!(points.iter().all(|p| (p.x - 17.0).abs() < 2.0 || (p.y - 83.0).abs() < 2.0), "{found:?}");
    }

    #[test]
    fn a_t_is_its_bar_and_its_stem() {
        let t = |x, y| bar(5, 95, 5, 19)(x, y) || bar(43, 57, 5, 95)(x, y);
        let found = trace(&draw(100, 100, t), 14.0);
        let points: Vec<&StrokePoint> = found.iter().flat_map(|s| &s.points).collect();
        assert!(points.iter().any(|p| p.x < 20.0 && (p.y - 12.0).abs() < 1.5), "{found:?}");
        assert!(points.iter().any(|p| p.x > 80.0 && (p.y - 12.0).abs() < 1.5), "{found:?}");
        assert!(points.iter().any(|p| p.y > 80.0 && (p.x - 50.0).abs() < 1.5), "{found:?}");
    }

    #[test]
    fn a_dot_becomes_a_short_dash() {
        // Bigger than the word's strokes are wide, as the dot of an i is.
        let dot = |x: i64, y: i64| ((x as f32 + 0.5 - 20.0).powi(2) + (y as f32 + 0.5 - 20.0).powi(2)).sqrt() <= 12.0;
        let found = trace(&draw(40, 40, dot), 8.0);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].points.len(), 2);
        // Across half its width, through its middle.
        let xs: Vec<f32> = found[0].points.iter().map(|p| p.x).collect();
        assert!((xs[1] - xs[0] - 12.0).abs() < 1.5, "{found:?}");
        assert!(found[0].points.iter().all(|p| (p.x - 20.0).abs() < 7.0 && (p.y - 20.0).abs() < 1.0), "{found:?}");
    }

    #[test]
    fn branches_inside_their_junctions_grown_disc_are_pruned_and_longer_ones_kept() {
        // A stem down from a junction of radius 5, a stub to a corner, and a serif.
        let lines = vec![
            vec![[50.0, 50.0, 5.0], [50.0, 90.0, 5.0]],
            vec![[50.0, 50.0, 5.0], [54.0, 46.0, 0.5]],
            vec![[50.0, 50.0, 5.0], [38.0, 50.0, 1.5]],
        ];
        let mut axis = Axis::new(&lines, |_| true);
        axis.prune(1.5);
        let lines = axis.polylines(40.0);
        // The stub went; the stem and serif carry on through the junction as one line.
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert_eq!(lines[0].points.len(), 3);
        assert!(!lines[0].closed);
        assert_eq!(lines[0].free, [true, true]);
    }

    #[test]
    fn a_ring_has_an_outline_outside_and_one_round_its_hole() {
        let ring = draw(12, 12, |x, y| (2..10).contains(&x) && (2..10).contains(&y) && !((4..8).contains(&x) && (4..8).contains(&y)));
        let letter = components(&ring, true).remove(0);
        let mut loops: Vec<Vec<[i32; 2]>> = outlines(&letter)
            .into_iter()
            .map(|mut outline| {
                outline.sort();
                outline
            })
            .collect();
        loops.sort();
        assert_eq!(loops, vec![vec![[2, 2], [2, 10], [10, 2], [10, 10]], vec![[4, 4], [4, 8], [8, 4], [8, 8]]]);
    }

    #[test]
    fn pixels_touching_only_at_a_corner_are_joined_into_one_outline() {
        let diagonal = draw(6, 6, |x, y| (x == 1 && y == 1) || (x == 2 && y == 2));
        let letter = components(&diagonal, true).remove(0);
        assert_eq!(outlines(&letter).len(), 1);
    }

    #[test]
    fn crossing_segments_are_caught_and_end_to_end_ones_are_not() {
        assert!(any_crossing(&[[0, 0, 10, 10], [0, 10, 10, 0]]));
        assert!(!any_crossing(&[[0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 0]]));
        // One running back over the other.
        assert!(any_crossing(&[[0, 0, 10, 0], [10, 0, 5, 0]]));
        // An end resting on another's middle.
        assert!(any_crossing(&[[0, 0, 10, 0], [5, 0, 5, 5]]));
    }

    /// The outline of a letter on a real card - Black Market Connections - on
    /// which discretising a curved Voronoi edge in 32-bit floats never
    /// finished, until it asked for 64 GB.
    const RUNAWAY_LETTER: [[i32; 4]; 78] = [
            [27872, 5520, 27872, 5600], [27872, 5600, 28032, 5632], [28032, 5632, 28080, 5680], [28080, 5680, 28080, 5728],
            [28080, 5728, 28096, 5728], [28096, 5728, 28096, 5808], [28096, 5808, 28112, 5808], [28112, 5808, 28112, 6576],
            [28112, 6576, 28128, 6576], [28128, 6576, 28128, 6624], [28128, 6624, 28160, 6656], [28160, 6656, 28160, 6704],
            [28160, 6704, 28240, 6784], [28240, 6784, 28272, 6784], [28272, 6784, 28272, 6800], [28272, 6800, 28304, 6800],
            [28304, 6800, 28336, 6832], [28336, 6832, 28432, 6832], [28432, 6832, 28432, 6848], [28432, 6848, 28688, 6832],
            [28688, 6832, 28688, 6816], [28688, 6816, 28736, 6816], [28736, 6816, 28736, 6800], [28736, 6800, 28864, 6752],
            [28864, 6752, 28960, 6656], [28960, 6656, 29024, 6656], [29024, 6656, 29024, 6832], [29024, 6832, 29168, 6832],
            [29168, 6832, 29168, 6816], [29168, 6816, 29232, 6816], [29232, 6816, 29232, 6800], [29232, 6800, 29424, 6784],
            [29424, 6784, 29424, 6768], [29424, 6768, 29472, 6752], [29472, 6752, 29472, 6672], [29472, 6672, 29456, 6656],
            [29456, 6656, 29392, 6656], [29392, 6656, 29392, 6672], [29392, 6672, 29312, 6656], [29312, 6656, 29280, 6624],
            [29280, 6624, 29280, 6544], [29280, 6544, 29264, 6544], [29264, 6544, 29264, 5488], [29264, 5488, 29248, 5472],
            [29248, 5472, 28784, 5488], [28784, 5488, 28752, 5520], [28752, 5520, 28752, 5584], [28752, 5584, 28768, 5600],
            [28768, 5600, 28944, 5632], [28944, 5632, 28992, 5680], [28992, 5680, 29008, 5856], [29008, 5856, 29024, 5856],
            [29024, 5856, 29024, 6464], [29024, 6464, 28960, 6528], [28960, 6528, 28880, 6560], [28880, 6560, 28864, 6592],
            [28864, 6592, 28816, 6592], [28816, 6592, 28784, 6624], [28784, 6624, 28704, 6624], [28704, 6624, 28704, 6640],
            [28704, 6640, 28560, 6640], [28560, 6640, 28560, 6624], [28560, 6624, 28512, 6624], [28512, 6624, 28512, 6608],
            [28512, 6608, 28448, 6592], [28448, 6592, 28448, 6560], [28448, 6560, 28400, 6528], [28400, 6528, 28400, 6480],
            [28400, 6480, 28384, 6480], [28384, 6480, 28384, 6432], [28384, 6432, 28368, 6432], [28368, 6432, 28368, 5488],
            [28368, 5488, 28352, 5472], [28352, 5472, 28080, 5472], [28080, 5472, 28080, 5488], [28080, 5488, 27888, 5488],
            [27888, 5488, 27888, 5520], [27888, 5520, 27872, 5520],
    ];

    #[test]
    fn a_letter_that_once_ran_away_finishes_quickly() {
        let started = std::time::Instant::now();
        let axis = medial_axis(RUNAWAY_LETTER.to_vec(), &Settings::default());
        assert!(axis.is_some_and(|lines| !lines.is_empty()));
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }

    #[test]
    fn lines_carrying_straight_on_through_a_junction_are_one_stroke() {
        // A plus: two strokes crossing, each one line through the junction.
        let lines = vec![
            vec![[0.0, 10.0, 2.0], [10.0, 10.0, 2.0]],
            vec![[20.0, 10.0, 2.0], [10.0, 10.0, 2.0]],
            vec![[10.0, 0.0, 2.0], [10.0, 10.0, 2.0]],
            vec![[10.0, 20.0, 2.0], [10.0, 10.0, 2.0]],
        ];
        let strokes = Axis::new(&lines, |_| true).polylines(40.0);
        assert_eq!(strokes.len(), 2, "{strokes:?}");
        assert!(strokes.iter().all(|line| line.points.len() == 3 && !line.closed));
        // A T: the bar is one stroke, the stem another.
        let t = vec![lines[0].clone(), lines[1].clone(), lines[3].clone()];
        assert_eq!(Axis::new(&t, |_| true).polylines(40.0).len(), 2);
    }

    /// A stroke 20 long from a tip at x = 0, its half-width along it given by `width`.
    fn tapering(width: impl Fn(f32) -> f32, free: [bool; 2]) -> AxisLine {
        let points = (0..=20).map(|x| [x as f32, 0.0, width(x as f32)]).collect();
        AxisLine { points, closed: false, free }
    }

    #[test]
    fn a_serif_coming_to_a_point_stops_half_a_pen_width_before_it() {
        // Half-width 0 at the point, growing quickly: thick enough at once.
        let serif = tapering(|x| (0.5 * x).min(4.0), [true, false]);
        let trimmed = trim_for_pen(serif, 2.0, 4.0).unwrap();
        assert!((trimmed[0][0] - 2.0).abs() < 1e-4, "{trimmed:?}");
        assert_eq!(trimmed.last().unwrap()[0], 20.0);
    }

    #[test]
    fn a_long_sliver_is_cut_back_to_where_the_letter_is_half_as_wide_as_the_pen() {
        // Half-width 0.1 a pixel from the tip: 1 - half the pen's 2 - at x = 10.
        let tail = tapering(|x| (0.1 * x).min(4.0), [true, false]);
        let trimmed = trim_for_pen(tail, 2.0, 4.0).unwrap();
        assert!((trimmed[0][0] - 10.0).abs() < 1e-4, "{trimmed:?}");
    }

    #[test]
    fn a_stroke_thinner_than_the_pen_stops_short_by_the_overshoot() {
        // Half-width 0.5 everywhere against a pen 2 in radius: the ink's round
        // end would reach 2 past the line's end, the letter only 0.5 past it.
        let thin = tapering(|_| 0.5, [true, false]);
        let trimmed = trim_for_pen(thin, 2.0, 0.5).unwrap();
        assert!((trimmed[0][0] - 1.5).abs() < 1e-4, "{trimmed:?}");
    }

    #[test]
    fn only_tips_are_trimmed_and_ticks_the_stem_covers_go() {
        let joined = tapering(|x| (0.25 * x).min(4.0), [false, false]);
        assert_eq!(trim_for_pen(joined.clone(), 2.0, 4.0), Some(joined.points));
        // A short serif tick off a stem, thinner than the pen along all of it.
        let tick = AxisLine { points: vec![[0.0, 0.0, 0.3], [1.0, 0.0, 0.4]], closed: false, free: [true, false] };
        assert_eq!(trim_for_pen(tick, 2.0, 4.0), None);
        // A dash with tips at both ends keeps its middle.
        let dash = tapering(|_| 0.5, [true, true]);
        let kept = trim_for_pen(dash, 20.0, 0.5).unwrap();
        assert!((kept[0][0] - 8.0).abs() < 1e-4 && (kept.last().unwrap()[0] - 12.0).abs() < 1e-4, "{kept:?}");
    }

    #[test]
    fn an_axis_that_goes_round_is_one_loop() {
        let square = vec![vec![[0.0, 0.0, 2.0], [10.0, 0.0, 2.0], [10.0, 10.0, 2.0], [0.0, 10.0, 2.0], [0.0, 0.0, 2.0]]];
        let lines = Axis::new(&square, |_| true).polylines(40.0);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].points.len(), 4);
        assert!(lines[0].closed);
    }

    #[test]
    fn straight_stretches_keep_corner_points_and_curves_get_curve_points() {
        let w = 10.0;
        // A long straight run, then a gentle curve.
        let line = [[0.0, 0.0], [40.0, 0.0], [45.0, 1.0], [49.0, 3.0], [52.0, 6.0]];
        let points = editor_points(&line, false, w, &Settings::default());
        let smooth: Vec<bool> = points.iter().map(|p| p.smooth).collect();
        assert_eq!(smooth, vec![false, false, true, true, false]);
    }
}


