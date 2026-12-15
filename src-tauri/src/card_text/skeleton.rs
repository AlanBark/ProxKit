//! From a word's letters to pen strokes along their centre lines.
//!
//! The letters are thinned to one-pixel lines, the lines read as a graph of
//! ends, junctions and the paths between them, the stubs thinning leaves at
//! serifs pruned, and paths that carry straight on through a junction - both
//! halves of a T's bar, the stem of a + - joined so the pen lifts less.
//! Each stroke is then smoothed and cut down to the few points the editor's
//! corner and curve points need to follow it.

use std::collections::HashSet;

use super::mask::{components, Bitmap};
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

type Pixel = (i64, i64);
type Vec2 = [f32; 2];

/// Zhang-Suen thinning: peels ink off the outside, a layer at a time, until
/// only lines one pixel wide are left - each down the middle of a stroke.
pub fn thin(ink: &Bitmap) -> Bitmap {
    let mut image = ink.clone();
    loop {
        let mut changed = false;
        for pass in 0..2 {
            let mut peel = Vec::new();
            for (x, y) in image.ink() {
                let (x, y) = (x as i64, y as i64);
                // Round from north, clockwise.
                let p = [
                    image.get(x, y - 1),
                    image.get(x + 1, y - 1),
                    image.get(x + 1, y),
                    image.get(x + 1, y + 1),
                    image.get(x, y + 1),
                    image.get(x - 1, y + 1),
                    image.get(x - 1, y),
                    image.get(x - 1, y - 1),
                ];
                let neighbours = p.iter().filter(|&&ink| ink).count();
                if !(2..=6).contains(&neighbours) {
                    continue;
                }
                let crossings = (0..8).filter(|&i| !p[i] && p[(i + 1) % 8]).count();
                if crossings != 1 {
                    continue;
                }
                let (north, east, south, west) = (p[0], p[2], p[4], p[6]);
                let keep = if pass == 0 {
                    (north && east && south) || (east && south && west)
                } else {
                    (north && east && west) || (north && south && west)
                };
                if !keep {
                    peel.push((x as usize, y as usize));
                }
            }
            changed |= !peel.is_empty();
            for (x, y) in peel {
                image.set(x, y, false);
            }
        }
        if !changed {
            return image;
        }
    }
}

/// A line pixel's neighbours along the line. Corner neighbours count only when
/// no edge neighbour already links the two, so a staircase step is a path, not
/// a three-way junction.
fn line_neighbours(line: &Bitmap, (x, y): Pixel) -> Vec<Pixel> {
    let mut found: Vec<Pixel> = [(0, -1), (1, 0), (0, 1), (-1, 0)]
        .into_iter()
        .map(|(dx, dy)| (x + dx, y + dy))
        .filter(|&(nx, ny)| line.get(nx, ny))
        .collect();
    for (dx, dy) in [(1, -1), (1, 1), (-1, 1), (-1, -1)] {
        if line.get(x + dx, y + dy) && !line.get(x + dx, y) && !line.get(x, y + dy) {
            found.push((x + dx, y + dy));
        }
    }
    found
}

fn centre_of((x, y): Pixel) -> Vec2 {
    [x as f32 + 0.5, y as f32 + 0.5]
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}

fn length(v: Vec2) -> f32 {
    v[0].hypot(v[1])
}

fn path_length(points: &[Vec2]) -> f32 {
    points.windows(2).map(|w| length(sub(w[1], w[0]))).sum()
}

/// A path between two nodes - ends or junctions - of the thinned lines.
#[derive(Clone, Debug)]
struct Edge {
    nodes: [usize; 2],
    /// From the first node's centre to the second's.
    points: Vec<Vec2>,
}

struct Graph {
    node_centres: Vec<Vec2>,
    edges: Vec<Edge>,
    /// Lines with no ends or junctions at all: the O in "Of".
    loops: Vec<Vec<Vec2>>,
}

fn read_graph(line: &Bitmap) -> Graph {
    let index = |(x, y): Pixel| y as usize * line.width + x as usize;
    let pixels: Vec<Pixel> = line.ink().map(|(x, y)| (x as i64, y as i64)).collect();
    let mut degree = vec![0usize; line.width * line.height];
    for &p in &pixels {
        degree[index(p)] = line_neighbours(line, p).len();
    }

    // Each end is a node; touching junction pixels are one node between them.
    let mut node_of: Vec<Option<usize>> = vec![None; line.width * line.height];
    let mut node_centres = Vec::new();
    for &p in &pixels {
        if degree[index(p)] == 2 || node_of[index(p)].is_some() {
            continue;
        }
        let id = node_centres.len();
        let mut members = vec![p];
        node_of[index(p)] = Some(id);
        let mut next = 0;
        while next < members.len() && degree[index(p)] >= 3 {
            let at = members[next];
            next += 1;
            for n in line_neighbours(line, at) {
                if degree[index(n)] >= 3 && node_of[index(n)].is_none() {
                    node_of[index(n)] = Some(id);
                    members.push(n);
                }
            }
        }
        let count = members.len() as f32;
        let sum = members.iter().map(|&m| centre_of(m)).fold([0.0, 0.0], |s, c| [s[0] + c[0], s[1] + c[1]]);
        node_centres.push([sum[0] / count, sum[1] / count]);
    }

    let mut visited = vec![false; line.width * line.height];
    let mut direct: HashSet<(Pixel, Pixel)> = HashSet::new();
    let mut edges = Vec::new();
    for &p in &pixels {
        let Some(from) = node_of[index(p)] else { continue };
        for q in line_neighbours(line, p) {
            if let Some(to) = node_of[index(q)] {
                // Two nodes side by side.
                if to != from && direct.insert((p.min(q), p.max(q))) {
                    edges.push(Edge { nodes: [from, to], points: vec![node_centres[from], node_centres[to]] });
                }
                continue;
            }
            if visited[index(q)] {
                continue;
            }
            let mut points = vec![node_centres[from], centre_of(q)];
            visited[index(q)] = true;
            let (mut previous, mut current) = (p, q);
            let to = loop {
                let Some(next) = line_neighbours(line, current).into_iter().find(|&n| n != previous) else {
                    break None;
                };
                if let Some(node) = node_of[index(next)] {
                    points.push(node_centres[node]);
                    break Some(node);
                }
                if visited[index(next)] {
                    break None;
                }
                visited[index(next)] = true;
                points.push(centre_of(next));
                previous = current;
                current = next;
            };
            if let Some(to) = to {
                edges.push(Edge { nodes: [from, to], points });
            }
        }
    }

    let mut loops = Vec::new();
    for &p in &pixels {
        if degree[index(p)] != 2 || visited[index(p)] {
            continue;
        }
        let mut points = vec![centre_of(p)];
        visited[index(p)] = true;
        let (mut previous, mut current) = (p, p);
        while let Some(next) = line_neighbours(line, current).into_iter().find(|&n| n != previous && !visited[index(n)]) {
            visited[index(next)] = true;
            points.push(centre_of(next));
            previous = current;
            current = next;
        }
        if points.len() >= 3 {
            loops.push(points);
        }
    }

    Graph { node_centres, edges, loops }
}

/// How many edge ends meet at each node.
fn degrees(graph: &Graph) -> Vec<usize> {
    let mut degree = vec![0; graph.node_centres.len()];
    for edge in &graph.edges {
        degree[edge.nodes[0]] += 1;
        degree[edge.nodes[1]] += 1;
    }
    degree
}

/// Whether an edge runs from a junction to a dead end, and if so its end at the junction.
fn stub_end(graph: &Graph, degree: &[usize], edge: usize) -> Option<End> {
    let [a, b] = graph.edges[edge].nodes;
    if a == b {
        None
    } else if degree[a] >= 3 && degree[b] == 1 {
        Some((edge, false))
    } else if degree[b] >= 3 && degree[a] == 1 {
        Some((edge, true))
    } else {
        None
    }
}

/// Cuts what thinning leaves at the ends of strokes and the corners of letters:
///
/// - spurs: any dead end shorter than `spur` off a junction;
/// - forks: where a stroke ends in two prongs shorter than `fork`, splayed
///   either side of the way it was going. That is what a wedge serif or a
///   square stroke end thins to. An r's arm is not cut, as the stem carries
///   straight on past it rather than splitting round.
fn prune(graph: &mut Graph, spur: f32, fork: f32, reach: f32) {
    let min_splay = 20f32.to_radians();
    let max_splay = 115f32.to_radians();
    loop {
        let degree = degrees(graph);
        let mut cut = vec![false; graph.edges.len()];
        for edge in 0..graph.edges.len() {
            if stub_end(graph, &degree, edge).is_some() && path_length(&graph.edges[edge].points) < spur {
                cut[edge] = true;
            }
        }

        let mut at_node: Vec<Vec<End>> = vec![Vec::new(); graph.node_centres.len()];
        for edge in 0..graph.edges.len() {
            at_node[graph.edges[edge].nodes[0]].push((edge, false));
            at_node[graph.edges[edge].nodes[1]].push((edge, true));
        }
        for ends in at_node.iter().filter(|ends| ends.len() == 3) {
            let prongs: Vec<End> = ends
                .iter()
                .copied()
                .filter(|&(edge, _)| {
                    stub_end(graph, &degree, edge).is_some() && path_length(&graph.edges[edge].points) < fork
                })
                .collect();
            let Some(&stem) = ends.iter().find(|end| !prongs.contains(end)) else { continue };
            if prongs.len() != 2 {
                continue;
            }
            // The way the stroke would carry on past the junction, and each prong's turn off it.
            let back = heading(graph, stem, reach);
            let onward = [-back[0], -back[1]];
            let turn = |end: End| {
                let h = heading(graph, end, reach);
                (onward[0] * h[1] - onward[1] * h[0]).atan2(onward[0] * h[0] + onward[1] * h[1])
            };
            let (first, second) = (turn(prongs[0]), turn(prongs[1]));
            let splayed = |t: f32| (min_splay..=max_splay).contains(&t.abs());
            if first.signum() != second.signum() && splayed(first) && splayed(second) {
                cut[prongs[0].0] = true;
                cut[prongs[1].0] = true;
            }
        }

        if !cut.contains(&true) {
            break;
        }
        let mut index = 0;
        graph.edges.retain(|_| {
            index += 1;
            !cut[index - 1]
        });
    }
}

/// Merges junctions joined by a link shorter than `max_length` into one, as
/// where two strokes cross thinning often leaves two junctions a pixel or two
/// apart rather than one.
fn merge_close_junctions(graph: &mut Graph, max_length: f32) {
    loop {
        let degree = degrees(graph);
        let Some(link) = graph.edges.iter().position(|edge| {
            let [a, b] = edge.nodes;
            a != b && degree[a] >= 3 && degree[b] >= 3 && path_length(&edge.points) < max_length
        }) else {
            break;
        };
        let [keep, gone] = graph.edges.remove(link).nodes;
        let (k, g) = (graph.node_centres[keep], graph.node_centres[gone]);
        let centre = [(k[0] + g[0]) / 2.0, (k[1] + g[1]) / 2.0];
        graph.node_centres[keep] = centre;
        for edge in &mut graph.edges {
            for side in 0..2 {
                if edge.nodes[side] == gone {
                    edge.nodes[side] = keep;
                }
            }
            if edge.nodes[0] == keep {
                edge.points[0] = centre;
            }
            if edge.nodes[1] == keep {
                *edge.points.last_mut().unwrap() = centre;
            }
        }
    }
}

/// An edge's end: which edge, and whether it is the end at its second node.
type End = (usize, bool);

fn end_node(graph: &Graph, (edge, last): End) -> usize {
    graph.edges[edge].nodes[last as usize]
}

/// Which way an edge leaves its node, looking `reach` along it.
fn heading(graph: &Graph, (edge, last): End, reach: f32) -> Vec2 {
    let points = &graph.edges[edge].points;
    let ordered: Vec<Vec2> = if last { points.iter().rev().copied().collect() } else { points.clone() };
    let start = ordered[0];
    let mut travelled = 0.0;
    let mut target = *ordered.last().unwrap();
    for pair in ordered.windows(2) {
        travelled += length(sub(pair[1], pair[0]));
        if travelled >= reach {
            target = pair[1];
            break;
        }
    }
    let d = sub(target, start);
    let l = length(d).max(f32::EPSILON);
    [d[0] / l, d[1] / l]
}

/// Pairs up the edge ends at each node that carry straight on through it.
/// Two ends at a node always pair (a bend); at a junction only those heading
/// within `max_bend` of opposite ways do, most nearly straight first.
fn pair_ends(graph: &Graph, reach: f32, max_bend_cos: f32) -> Vec<Option<End>> {
    let ends: Vec<End> = (0..graph.edges.len()).flat_map(|e| [(e, false), (e, true)]).collect();
    let slot = |(edge, last): End| edge * 2 + last as usize;
    let mut partner: Vec<Option<End>> = vec![None; ends.len()];

    let mut at_node: Vec<Vec<End>> = vec![Vec::new(); graph.node_centres.len()];
    for &end in &ends {
        at_node[end_node(graph, end)].push(end);
    }
    for node_ends in at_node {
        if node_ends.len() < 2 {
            continue;
        }
        if node_ends.len() == 2 {
            partner[slot(node_ends[0])] = Some(node_ends[1]);
            partner[slot(node_ends[1])] = Some(node_ends[0]);
            continue;
        }
        let headings: Vec<Vec2> = node_ends.iter().map(|&end| heading(graph, end, reach)).collect();
        let mut pairs = Vec::new();
        for i in 0..node_ends.len() {
            for j in i + 1..node_ends.len() {
                let dot = headings[i][0] * headings[j][0] + headings[i][1] * headings[j][1];
                if dot <= -max_bend_cos {
                    pairs.push((dot, i, j));
                }
            }
        }
        pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (_, i, j) in pairs {
            let (a, b) = (node_ends[i], node_ends[j]);
            if partner[slot(a)].is_none() && partner[slot(b)].is_none() {
                partner[slot(a)] = Some(b);
                partner[slot(b)] = Some(a);
            }
        }
    }
    partner
}

/// Follows paired ends from edge to edge, giving each stroke's points and
/// whether it came back round to where it began.
fn chain(graph: &Graph, partner: &[Option<End>]) -> Vec<(Vec<Vec2>, bool)> {
    let slot = |(edge, last): End| edge * 2 + last as usize;
    let mut used = vec![false; graph.edges.len()];
    let mut strokes = Vec::new();

    let walk = |start: End, used: &mut Vec<bool>| -> (Vec<Vec2>, bool) {
        let mut points: Vec<Vec2> = Vec::new();
        let mut entry = start;
        loop {
            let (edge, last) = entry;
            used[edge] = true;
            let edge_points = &graph.edges[edge].points;
            let ordered: Vec<Vec2> = if last { edge_points.iter().rev().copied().collect() } else { edge_points.clone() };
            let skip = usize::from(!points.is_empty());
            points.extend(ordered.into_iter().skip(skip));
            let exit = (edge, !last);
            match partner[slot(exit)] {
                Some(next) if next == start => {
                    points.pop();
                    return (points, true);
                }
                Some(next) if !used[next.0] => entry = next,
                _ => return (points, false),
            }
        }
    };

    // Open strokes first, from their free ends; whatever is left goes round in circles.
    for edge in 0..graph.edges.len() {
        for start in [(edge, false), (edge, true)] {
            if !used[edge] && partner[slot(start)].is_none() {
                strokes.push(walk(start, &mut used));
            }
        }
    }
    for edge in 0..graph.edges.len() {
        if !used[edge] {
            strokes.push(walk((edge, false), &mut used));
        }
    }
    strokes
}

/// Evens out the pixel steps, keeping an open stroke's ends where they are.
fn smooth_path(points: &[Vec2], closed: bool, passes: usize) -> Vec<Vec2> {
    let mut current = points.to_vec();
    let n = current.len();
    if n < 3 {
        return current;
    }
    for _ in 0..passes {
        let previous = current.clone();
        for i in 0..n {
            if !closed && (i == 0 || i == n - 1) {
                continue;
            }
            let (a, b, c) = (previous[(i + n - 1) % n], previous[i], previous[(i + 1) % n]);
            current[i] = [(a[0] + 2.0 * b[0] + c[0]) / 4.0, (a[1] + 2.0 * b[1] + c[1]) / 4.0];
        }
    }
    current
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

/// Ramer-Douglas-Peucker: the fewest of the points that stay within
/// `tolerance` of the rest.
fn simplify_open(points: &[Vec2], tolerance: f32) -> Vec<Vec2> {
    if points.len() <= 2 {
        return points.to_vec();
    }
    let (first, last) = (points[0], points[points.len() - 1]);
    let (mut far, mut far_distance) = (0, 0.0);
    for (i, &p) in points.iter().enumerate().skip(1).take(points.len() - 2) {
        let d = distance_to_segment(p, first, last);
        if d > far_distance {
            far = i;
            far_distance = d;
        }
    }
    if far_distance <= tolerance {
        return vec![first, last];
    }
    let mut left = simplify_open(&points[..=far], tolerance);
    let right = simplify_open(&points[far..], tolerance);
    left.pop();
    left.extend(right);
    left
}

fn simplify(points: &[Vec2], closed: bool, tolerance: f32) -> Vec<Vec2> {
    if !closed || points.len() < 4 {
        return simplify_open(points, tolerance);
    }
    // Split a loop at the point furthest from its start and simplify each half.
    let far = (1..points.len())
        .max_by(|&a, &b| length(sub(points[a], points[0])).total_cmp(&length(sub(points[b], points[0]))))
        .unwrap();
    let mut out = simplify_open(&points[..=far], tolerance);
    let mut back: Vec<Vec2> = points[far..].to_vec();
    back.push(points[0]);
    let back = simplify_open(&back, tolerance);
    out.pop();
    out.extend(&back[..back.len() - 1]);
    out
}

/// Marks the points where the stroke turns more sharply than `corner_degrees`
/// as corners; the rest it curves through.
fn with_corners(points: &[Vec2], closed: bool, corner_degrees: f32) -> Vec<StrokePoint> {
    let n = points.len();
    let cos_limit = corner_degrees.to_radians().cos();
    (0..n)
        .map(|i| {
            let [x, y] = points[i];
            let has_neighbours = closed || (i > 0 && i + 1 < n);
            let smooth = has_neighbours && n >= 3 && {
                let (a, b, c) = (points[(i + n - 1) % n], points[i], points[(i + 1) % n]);
                let (incoming, outgoing) = (sub(b, a), sub(c, b));
                let lengths = length(incoming) * length(outgoing);
                lengths > 0.0 && (incoming[0] * outgoing[0] + incoming[1] * outgoing[1]) / lengths >= cos_limit
            };
            StrokePoint { x, y, smooth }
        })
        .collect()
}

/// The centre-line strokes of the letters in `ink`, whose strokes are about
/// `stroke_width` pixels wide.
pub fn strokes(ink: &Bitmap, stroke_width: f32, settings: &Settings) -> Vec<Stroke> {
    let w = stroke_width.max(1.0);
    let line = thin(ink);
    let reach = (settings.reach * w).max(3.0);
    let mut graph = read_graph(&line);
    prune(&mut graph, (settings.spur * w).max(2.0), settings.fork * w, reach);
    merge_close_junctions(&mut graph, (settings.merge * w).max(2.0));

    let partner = pair_ends(&graph, reach, settings.straight_through.to_radians().cos());
    let mut paths = chain(&graph, &partner);
    paths.extend(graph.loops.iter().map(|points| (points.clone(), true)));

    // Each pass is a small blur; the spread of n of them is sqrt(n / 2). By
    // default about a quarter of the stroke width: enough to iron out the
    // wobble bold letters' edges give the line, far less than a pen's width.
    let sigma = settings.smoothing * w;
    let passes = ((2.0 * sigma * sigma).round() as usize).clamp(2, 60);
    let tolerance = (settings.tolerance * w).max(0.75);
    let mut found: Vec<Stroke> = paths
        .into_iter()
        .filter(|(points, _)| points.len() >= 2)
        .map(|(points, closed)| {
            let simple = simplify(&smooth_path(&points, closed, passes), closed, tolerance);
            Stroke { points: with_corners(&simple, closed, settings.corner), closed: closed && simple.len() >= 3 }
        })
        .collect();

    // Dots - a full stop, the dot of an i, a bullet - thin away to nothing,
    // or next to it. The pen gets a dash across their middle instead.
    for patch in components(ink, true) {
        let xs = patch.pixels.iter().map(|p| p.0 as f32);
        let ys = patch.pixels.iter().map(|p| p.1 as f32);
        let (left, right) = (xs.clone().fold(f32::MAX, f32::min), xs.fold(f32::MIN, f32::max) + 1.0);
        let (top, bottom) = (ys.clone().fold(f32::MAX, f32::min), ys.fold(f32::MIN, f32::max) + 1.0);
        let within = |p: &StrokePoint| p.x >= left - 0.5 && p.x <= right + 0.5 && p.y >= top - 0.5 && p.y <= bottom + 0.5;
        let traced = found.iter().any(|stroke| stroke.points.iter().any(within));
        if traced && (right - left).max(bottom - top) > 1.5 * w {
            continue;
        }
        found.retain(|stroke| !stroke.points.iter().all(within));
        let [cx, cy] = patch.centre();
        let half = (w / 4.0).max(0.5);
        found.push(Stroke {
            points: vec![
                StrokePoint { x: cx - half, y: cy, smooth: false },
                StrokePoint { x: cx + half, y: cy, smooth: false },
            ],
            closed: false,
        });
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

    fn span(stroke: &Stroke, axis: usize) -> f32 {
        let values: Vec<f32> = stroke.points.iter().map(|p| if axis == 0 { p.x } else { p.y }).collect();
        values.iter().copied().fold(f32::MIN, f32::max) - values.iter().copied().fold(f32::MAX, f32::min)
    }

    #[test]
    fn thinning_leaves_a_one_pixel_line_down_the_middle_of_a_bar() {
        let line = thin(&draw(60, 20, bar(5, 55, 6, 13)));
        let pixels: Vec<_> = line.ink().collect();
        assert!(pixels.len() > 35, "{}", pixels.len());
        let rows: HashSet<usize> = pixels.iter().map(|&(_, y)| y).collect();
        assert!(rows.iter().all(|&y| (8..=10).contains(&y)), "{rows:?}");
        // One pixel wide: no two line pixels one above the other.
        assert!(pixels.iter().all(|&(x, y)| !line.get(x as i64, y as i64 + 1)));
    }

    #[test]
    fn a_bar_is_one_straight_stroke_along_its_middle() {
        let found = strokes(&draw(60, 20, bar(5, 55, 6, 13)), 7.0, &Settings::default());
        assert_eq!(found.len(), 1);
        let stroke = &found[0];
        assert!(!stroke.closed);
        assert_eq!(stroke.points.len(), 2);
        assert!(stroke.points.iter().all(|p| (p.y - 9.5).abs() < 1.0 && !p.smooth));
        assert!(span(stroke, 0) > 40.0);
    }

    #[test]
    fn a_ring_is_one_closed_stroke_of_curve_points() {
        let ring = |x: i64, y: i64| {
            let d = ((x as f32 - 30.0).powi(2) + (y as f32 - 30.0).powi(2)).sqrt();
            (16.0..22.0).contains(&d)
        };
        let found = strokes(&draw(60, 60, ring), 6.0, &Settings::default());
        assert_eq!(found.len(), 1);
        let stroke = &found[0];
        assert!(stroke.closed);
        assert!(stroke.points.len() >= 6);
        assert!(stroke.points.iter().all(|p| p.smooth));
        for p in &stroke.points {
            let r = ((p.x - 30.0).powi(2) + (p.y - 30.0).powi(2)).sqrt();
            assert!((17.0..21.0).contains(&r), "{r}");
        }
    }

    #[test]
    fn a_t_is_its_bar_right_across_and_its_stem() {
        let t = |x, y| bar(5, 55, 5, 11)(x, y) || bar(27, 33, 5, 55)(x, y);
        let found = strokes(&draw(60, 60, t), 6.0, &Settings::default());
        assert_eq!(found.len(), 2, "{found:?}");
        let across = found.iter().find(|s| span(s, 0) > 40.0).expect("the bar, in one stroke");
        assert!(span(across, 1) < 2.0);
        let down = found.iter().find(|s| span(s, 1) > 35.0).expect("the stem");
        assert!(span(down, 0) < 2.0);
    }

    #[test]
    fn a_plus_is_two_strokes_crossing() {
        let plus = |x, y| bar(5, 55, 27, 33)(x, y) || bar(27, 33, 5, 55)(x, y);
        let found = strokes(&draw(60, 60, plus), 6.0, &Settings::default());
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.iter().any(|s| span(s, 0) > 40.0 && span(s, 1) < 2.0));
        assert!(found.iter().any(|s| span(s, 1) > 40.0 && span(s, 0) < 2.0));
    }

    #[test]
    fn an_l_is_one_stroke_turning_a_corner() {
        let l = |x, y| bar(10, 16, 5, 55)(x, y) || bar(10, 50, 49, 55)(x, y);
        let found = strokes(&draw(60, 60, l), 6.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        let stroke = &found[0];
        assert!(span(stroke, 0) > 30.0 && span(stroke, 1) > 40.0);
        assert!(stroke.points.iter().all(|p| !p.smooth));
        assert!(stroke.points.len() <= 4, "{:?}", stroke.points);
    }

    #[test]
    fn a_serif_bump_is_pruned_rather_than_left_as_a_stub() {
        let with_bump = |x, y| bar(5, 55, 20, 27)(x, y) || bar(28, 32, 27, 30)(x, y);
        let found = strokes(&draw(60, 40, with_bump), 7.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(span(&found[0], 1) < 2.0);
    }

    #[test]
    fn a_serif_foot_is_cut_back_to_the_stem() {
        let serifed = |x, y| bar(26, 34, 5, 50)(x, y) || bar(19, 41, 45, 51)(x, y);
        let found = strokes(&draw(60, 60, serifed), 8.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(span(&found[0], 0) < 3.0, "{found:?}");
        assert!(span(&found[0], 1) > 30.0);
    }

    #[test]
    fn a_short_arm_off_a_stem_is_kept() {
        let r = |x, y| bar(26, 34, 8, 55)(x, y) || bar(34, 48, 14, 20)(x, y);
        let found = strokes(&draw(60, 60, r), 8.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        let reach = found[0].points.iter().map(|p| p.x).fold(f32::MIN, f32::max);
        assert!(reach > 42.0, "{found:?}");
    }

    #[test]
    fn the_bar_of_a_bold_t_is_not_taken_for_a_serif() {
        // Arms a little over twice the stroke width either side of the stem.
        let t = |x, y| bar(10, 50, 5, 13)(x, y) || bar(26, 34, 5, 55)(x, y);
        let found = strokes(&draw(60, 60, t), 8.0, &Settings::default());
        assert!(found.iter().any(|s| span(s, 0) > 28.0), "{found:?}");
    }

    #[test]
    fn a_dot_becomes_a_short_dash() {
        let dot = |x: i64, y: i64| ((x as f32 - 10.0).powi(2) + (y as f32 - 10.0).powi(2)).sqrt() <= 3.0;
        let found = strokes(&draw(20, 20, dot), 6.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        let dash = &found[0];
        assert_eq!(dash.points.len(), 2);
        assert!(span(dash, 0) > 0.5 && span(dash, 0) < 6.0);
        assert!(dash.points.iter().all(|p| (p.x - 10.5).abs() < 3.0 && (p.y - 10.5).abs() < 1.0));
    }

    #[test]
    fn a_big_solid_dot_becomes_a_dash_too() {
        let bullet = |x: i64, y: i64| ((x as f32 - 20.0).powi(2) + (y as f32 - 20.0).powi(2)).sqrt() <= 10.0;
        let found = strokes(&draw(40, 40, bullet), 10.0, &Settings::default());
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].points.len(), 2);
        assert!(found[0].points.iter().all(|p| (p.x - 20.5).abs() < 4.0 && (p.y - 20.5).abs() < 1.0));
    }

    #[test]
    fn strokes_come_left_to_right() {
        let two = |x, y| bar(40, 46, 5, 40)(x, y) || bar(10, 16, 5, 40)(x, y);
        let found = strokes(&draw(60, 50, two), 6.0, &Settings::default());
        assert_eq!(found.len(), 2);
        assert!(found[0].points[0].x < found[1].points[0].x);
    }
}
