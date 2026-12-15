//! From a word's letters to pen strokes along their centre lines.
//!
//! 1. Thin the letters to lines one pixel wide.
//! 2. Read the lines as a graph: ends, junctions and the paths between them.
//! 3. Prune what thinning adds that the letters do not have - stubs reaching
//!    into the corners of square stroke ends, and the spike it pushes out of
//!    the point of a V. Serifs, which stick out past their stroke, stay.
//! 4. Rebuild each junction. Thinning bends lines as they near one, so the
//!    last stretch of each is cut off and the line carried straight on to
//!    meet the others: a T's stem meets its bar square, a serif meets its stem
//!    at a crisp angle, an L turns a sharp corner.
//! 5. Join lines that carry straight on through a junction into one stroke,
//!    so the pen lifts less: both halves of a T's bar, a serif foot.
//! 6. Split each stroke into straight runs, corners and curves, so the
//!    editor's corner and curve points follow the letter: straight where it
//!    is straight, sharp where it turns a corner, curved only where it curves.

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

fn add(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] + b[0], a[1] + b[1]]
}

fn scale(v: Vec2, by: f32) -> Vec2 {
    [v[0] * by, v[1] * by]
}

fn dot(a: Vec2, b: Vec2) -> f32 {
    a[0] * b[0] + a[1] * b[1]
}

fn cross(a: Vec2, b: Vec2) -> f32 {
    a[0] * b[1] - a[1] * b[0]
}

fn unit(v: Vec2) -> Vec2 {
    let l = length(v);
    if l > f32::EPSILON {
        [v[0] / l, v[1] / l]
    } else {
        [0.0, 0.0]
    }
}

/// How far each ink pixel's centre is from the nearest background pixel's -
/// about the stroke's half-width plus half a pixel at its middle. Off the
/// edge counts as background.
fn distance_map(ink: &Bitmap) -> Vec<f32> {
    let (width, height) = (ink.width as i64, ink.height as i64);
    let far = (width + height) as f32 * 2.0;
    let mut distance: Vec<f32> = (0..width * height)
        .map(|i| if ink.get(i % width, i / width) { far } else { 0.0 })
        .collect();
    let at = |distance: &[f32], x: i64, y: i64| {
        if x < 0 || y < 0 || x >= width || y >= height {
            0.0
        } else {
            distance[(y * width + x) as usize]
        }
    };
    let diagonal = std::f32::consts::SQRT_2;
    for y in 0..height {
        for x in 0..width {
            let i = (y * width + x) as usize;
            if distance[i] > 0.0 {
                distance[i] = distance[i]
                    .min(at(&distance, x - 1, y) + 1.0)
                    .min(at(&distance, x, y - 1) + 1.0)
                    .min(at(&distance, x - 1, y - 1) + diagonal)
                    .min(at(&distance, x + 1, y - 1) + diagonal);
            }
        }
    }
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let i = (y * width + x) as usize;
            if distance[i] > 0.0 {
                distance[i] = distance[i]
                    .min(at(&distance, x + 1, y) + 1.0)
                    .min(at(&distance, x, y + 1) + 1.0)
                    .min(at(&distance, x + 1, y + 1) + diagonal)
                    .min(at(&distance, x - 1, y + 1) + diagonal);
            }
        }
    }
    distance
}

/// The stroke's half-width at a point on the thinned lines.
struct Radii {
    distance: Vec<f32>,
    width: i64,
    height: i64,
}

impl Radii {
    fn new(ink: &Bitmap) -> Radii {
        Radii { distance: distance_map(ink), width: ink.width as i64, height: ink.height as i64 }
    }

    fn at(&self, [x, y]: Vec2) -> f32 {
        let (cx, cy) = (x.floor() as i64, y.floor() as i64);
        let mut most: f32 = 0.0;
        for dy in -1..=1 {
            for dx in -1..=1 {
                let (px, py) = (cx + dx, cy + dy);
                if px >= 0 && py >= 0 && px < self.width && py < self.height {
                    most = most.max(self.distance[(py * self.width + px) as usize]);
                }
            }
        }
        (most - 0.5).max(0.5)
    }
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

/// The edge ends meeting at each node.
fn ends_at_nodes(graph: &Graph) -> Vec<Vec<End>> {
    let mut at_node: Vec<Vec<End>> = vec![Vec::new(); graph.node_centres.len()];
    for edge in 0..graph.edges.len() {
        at_node[graph.edges[edge].nodes[0]].push((edge, false));
        at_node[graph.edges[edge].nodes[1]].push((edge, true));
    }
    at_node
}

/// How far an edge reaches from one end: straight across to its other end.
fn span(graph: &Graph, (edge, last): End) -> f32 {
    let [a, b] = graph.edges[edge].nodes;
    let (from, to) = if last { (b, a) } else { (a, b) };
    length(sub(graph.node_centres[to], graph.node_centres[from]))
}

/// Cuts what thinning adds that the letters do not have:
///
/// - stubs: dead ends no further from their junction than `settings.spur`
///   times the stroke's radius there. They do not reach past the stroke's own
///   edge, so are thinning reaching into a corner - of a square stroke end, a
///   bend - not a serif, which sticks out.
/// - spikes: where two strokes meet at a sharp point, as in a V, thinning
///   pushes a spike straight out of the point. A dead end pointing out of the
///   outside of a turn between two long strokes is one.
/// - with `settings.fork` above 0, serifs: pairs of short prongs splayed
///   either side of a stroke's end.
fn prune(graph: &mut Graph, radii: &Radii, settings: &Settings, w: f32) {
    let reach = (settings.reach * w).max(3.0);
    let spike_cos = 25f32.to_radians().cos();
    loop {
        let degree = degrees(graph);
        let at_node = ends_at_nodes(graph);
        let mut cut = vec![false; graph.edges.len()];
        for edge in 0..graph.edges.len() {
            let Some(end) = stub_end(graph, &degree, edge) else { continue };
            let node = end_node(graph, end);
            let r = radii.at(graph.node_centres[node]);
            let tip = span(graph, end);
            if tip <= settings.spur * r {
                cut[edge] = true;
                continue;
            }
            let others: Vec<End> = at_node[node].iter().copied().filter(|other| other.0 != edge).collect();
            if others.len() != 2 || tip > 5.0 * r {
                continue;
            }
            let long = |other: End| stub_end(graph, &degree, other.0).is_none() || span(graph, other) > 3.0 * r;
            if !(long(others[0]) && long(others[1])) {
                continue;
            }
            let turn = add(heading(graph, others[0], reach), heading(graph, others[1], reach));
            // Two strokes running straight through each other have no outside.
            if length(turn) < 0.5 {
                continue;
            }
            let outward = scale(unit(turn), -1.0);
            if dot(heading(graph, end, reach.min(tip)), outward) >= spike_cos {
                cut[edge] = true;
            }
        }

        if settings.fork > 0.0 {
            cut_serifs(graph, &degree, &at_node, settings.fork * w, reach, &mut cut);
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

/// Marks for cutting each pair of prongs shorter than `fork`, splayed off
/// either side of the way a stroke was going - what serifs thin to.
fn cut_serifs(graph: &Graph, degree: &[usize], at_node: &[Vec<End>], fork: f32, reach: f32, cut: &mut [bool]) {
    let (min_splay, max_splay) = (20f32.to_radians(), 115f32.to_radians());
    for ends in at_node.iter().filter(|ends| ends.len() == 3) {
        let prongs: Vec<End> = ends
            .iter()
            .copied()
            .filter(|&(edge, _)| stub_end(graph, degree, edge).is_some() && path_length(&graph.edges[edge].points) < fork)
            .collect();
        let Some(&stem) = ends.iter().find(|end| !prongs.contains(end)) else { continue };
        if prongs.len() != 2 {
            continue;
        }
        let onward = scale(heading(graph, stem, reach), -1.0);
        let turn = |end: End| {
            let h = heading(graph, end, reach);
            cross(onward, h).atan2(dot(onward, h))
        };
        let (first, second) = (turn(prongs[0]), turn(prongs[1]));
        let splayed = |t: f32| (min_splay..=max_splay).contains(&t.abs());
        if first.signum() != second.signum() && splayed(first) && splayed(second) {
            cut[prongs[0].0] = true;
            cut[prongs[1].0] = true;
        }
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

/// An edge's points, starting from the given end.
fn from_end(graph: &Graph, (edge, last): End) -> Vec<Vec2> {
    let points = &graph.edges[edge].points;
    if last {
        points.iter().rev().copied().collect()
    } else {
        points.clone()
    }
}

/// Which way an edge leaves its node, looking `reach` along it.
fn heading(graph: &Graph, end: End, reach: f32) -> Vec2 {
    let ordered = from_end(graph, end);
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
    unit(sub(target, start))
}

/// Pairs up the edge ends at each node that carry straight on through it.
/// Two ends at a node always pair (a bend); at a junction only those heading
/// within `max_bend` of opposite ways do, most nearly straight first.
fn pair_ends(graph: &Graph, reach: f32, max_bend_cos: f32) -> Vec<Option<End>> {
    let slot = |(edge, last): End| edge * 2 + last as usize;
    let mut partner: Vec<Option<End>> = vec![None; graph.edges.len() * 2];
    for node_ends in ends_at_nodes(graph) {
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
                let d = dot(headings[i], headings[j]);
                if d <= -max_bend_cos {
                    pairs.push((d, i, j));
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

/// Evens out pixel steps along every line, keeping each line's ends where they are.
fn smooth_lines(graph: &mut Graph, sigma: f32) {
    // At least a couple of passes, for the pixel steps themselves.
    let passes = ((2.0 * sigma * sigma).round() as usize).clamp(2, 60);
    for edge in &mut graph.edges {
        edge.points = smooth_path(&edge.points, false, passes);
    }
    for points in &mut graph.loops {
        *points = smooth_path(points, true, passes);
    }
}

/// Where a line from `p` heading `d` crosses one from `q` heading `e`, if both
/// get there going forwards and within `within` of their starts. None for
/// lines too near parallel to cross cleanly.
fn crossing(p: Vec2, d: Vec2, q: Vec2, e: Vec2, within: f32) -> Option<Vec2> {
    let denominator = cross(d, e);
    if denominator.abs() < 8f32.to_radians().sin() {
        return None;
    }
    let gap = sub(q, p);
    let s = cross(gap, e) / denominator;
    let t = cross(gap, d) / denominator;
    let ahead = |v: f32| (-0.5..=within).contains(&v);
    (ahead(s) && ahead(t)).then(|| add(p, scale(d, s)))
}

/// How far along from `p` heading `d` the segment from `a` to `b` is met, if it is.
fn meets_segment(p: Vec2, d: Vec2, a: Vec2, b: Vec2) -> Option<f32> {
    let along = sub(b, a);
    let denominator = cross(d, along);
    if denominator.abs() < 1e-6 {
        return None;
    }
    let gap = sub(a, p);
    let s = cross(gap, along) / denominator;
    let t = cross(gap, d) / denominator;
    ((-0.01..=1.01).contains(&t) && s >= -0.5).then_some(s)
}

/// The point nearest to all the lines, each a point and a heading.
fn nearest_to_lines(lines: &[(Vec2, Vec2)]) -> Option<Vec2> {
    let (mut a, mut b, mut c, mut bx, mut by) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for &(p, d) in lines {
        // Each line's projection off itself: I - d dᵀ.
        let (xx, xy, yy) = (1.0 - d[0] * d[0], -d[0] * d[1], 1.0 - d[1] * d[1]);
        a += xx;
        b += xy;
        c += yy;
        bx += xx * p[0] + xy * p[1];
        by += xy * p[0] + yy * p[1];
    }
    let determinant = a * c - b * b;
    if determinant.abs() < 1e-3 {
        return None;
    }
    Some([(c * bx - b * by) / determinant, (a * by - b * bx) / determinant])
}

/// A line's last stretch before a junction, as rebuilt.
struct Approach {
    end: End,
    /// How many of the line's points, from the junction, are cut off.
    cut: usize,
    /// Where the line now stops short of the junction.
    at: Vec2,
    /// Which way it heads into the junction.
    towards: Vec2,
}

/// Rebuilds every junction - and every bend left where pruning took a stub
/// off one. Thinning bends lines as they near a junction, so the last
/// `settings.junction` radii of each are cut off and the line carried
/// straight on instead:
///
/// - lines paired through the junction meet where they would cross: a
///   sharp corner for a bend, straight on through for a T's bar;
/// - every other line runs on until it meets one of those - a T's stem
///   meets its bar square on - or, where nothing carries through, all
///   meet at the point nearest to them all.
fn rebuild_junctions(graph: &mut Graph, partner: &[Option<End>], radii: &Radii, settings: &Settings, w: f32) {
    let slot = |(edge, last): End| edge * 2 + last as usize;
    let reach = (settings.reach * w).max(3.0);
    let mut cuts = vec![0usize; graph.edges.len() * 2];
    let mut new_ends: Vec<Option<Vec2>> = vec![None; graph.edges.len() * 2];

    for (node, ends) in ends_at_nodes(graph).into_iter().enumerate() {
        if ends.len() < 2 {
            continue;
        }
        let centre = graph.node_centres[node];
        let trim = settings.junction * radii.at(centre);
        let approaches: Vec<Approach> = ends
            .iter()
            .map(|&end| {
                let points = from_end(graph, end);
                let n = points.len();
                // Never more than 40% of the line, so a short line between two junctions keeps its middle.
                let most = ((n - 1) as f32 * 0.4) as usize;
                let mut cut = 0;
                while cut < most && length(sub(points[cut], centre)) < trim {
                    cut += 1;
                }
                let at = points[cut];
                let mut far = cut;
                let mut travelled = 0.0;
                while far + 1 < n && travelled < reach {
                    travelled += length(sub(points[far + 1], points[far]));
                    far += 1;
                }
                let towards = if far > cut { unit(sub(at, points[far])) } else { unit(sub(centre, at)) };
                Approach { end, cut, at, towards }
            })
            .collect();

        let mut through: Vec<[Vec2; 3]> = Vec::new();
        for approach in &approaches {
            let Some(other_end) = partner[slot(approach.end)] else { continue };
            if slot(other_end) <= slot(approach.end) {
                continue;
            }
            let Some(other) = approaches.iter().find(|a| a.end == other_end) else { continue };
            let meet = crossing(approach.at, approach.towards, other.at, other.towards, 3.0 * trim.max(1.0))
                .unwrap_or_else(|| scale(add(approach.at, other.at), 0.5));
            for a in [approach, other] {
                cuts[slot(a.end)] = a.cut;
                new_ends[slot(a.end)] = Some(meet);
            }
            through.push([approach.at, meet, other.at]);
        }

        let loose: Vec<&Approach> = approaches.iter().filter(|a| new_ends[slot(a.end)].is_none()).collect();
        let shared = if through.is_empty() {
            nearest_to_lines(&loose.iter().map(|a| (a.at, a.towards)).collect::<Vec<_>>())
                .filter(|point| length(sub(*point, centre)) <= 3.0 * trim.max(1.0))
                .unwrap_or(centre)
        } else {
            centre
        };
        for approach in loose {
            let hit = through
                .iter()
                .flat_map(|&[a, meet, b]| {
                    [
                        meets_segment(approach.at, approach.towards, a, meet),
                        meets_segment(approach.at, approach.towards, meet, b),
                    ]
                })
                .flatten()
                .filter(|&s| s <= 3.0 * trim.max(1.0))
                .min_by(f32::total_cmp);
            let end = match hit {
                Some(s) => add(approach.at, scale(approach.towards, s)),
                None => shared,
            };
            cuts[slot(approach.end)] = approach.cut;
            new_ends[slot(approach.end)] = Some(end);
        }
    }

    for (edge, line) in graph.edges.iter_mut().enumerate() {
        let n = line.points.len();
        let (front, back) = (slot((edge, false)), slot((edge, true)));
        let (from, to) = (cuts[front], n - 1 - cuts[back]);
        if from > to {
            continue;
        }
        let mut points = Vec::with_capacity(to - from + 3);
        points.push(new_ends[front].unwrap_or(line.points[0]));
        points.extend_from_slice(&line.points[from..=to]);
        points.push(new_ends[back].unwrap_or(line.points[n - 1]));
        points.dedup();
        line.points = points;
    }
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
            let ordered = from_end(graph, entry);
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

/// Points every `step` along the path, so turns can be measured over a
/// distance by counting points.
fn resample(points: &[Vec2], closed: bool, step: f32) -> Vec<Vec2> {
    let mut path = points.to_vec();
    if closed && path.len() > 1 {
        path.push(path[0]);
    }
    let mut out = vec![path[0]];
    let mut carried = 0.0;
    for pair in path.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let l = length(sub(b, a));
        let mut along = step - carried;
        while along <= l {
            out.push(add(a, scale(sub(b, a), along / l)));
            along += step;
        }
        carried = l - (along - step);
    }
    let last = *path.last().unwrap();
    if closed {
        // The way back to the start is already there.
        if out.len() > 1 && length(sub(*out.last().unwrap(), last)) < 0.5 * step {
            out.pop();
        }
    } else if length(sub(*out.last().unwrap(), last)) > 0.01 {
        if length(sub(*out.last().unwrap(), last)) < 0.5 * step && out.len() > 1 {
            out.pop();
        }
        out.push(last);
    }
    out
}

fn distance_to_segment(p: Vec2, a: Vec2, b: Vec2) -> f32 {
    let ab = sub(b, a);
    let len2 = dot(ab, ab);
    if len2 == 0.0 {
        return length(sub(p, a));
    }
    let t = (dot(sub(p, a), ab) / len2).clamp(0.0, 1.0);
    length(sub(p, add(a, scale(ab, t))))
}

/// Ramer-Douglas-Peucker: which of the points to keep so the rest stay within
/// `tolerance` of the lines between them. Always keeps the first and last.
fn simplify(points: &[Vec2], tolerance: f32) -> Vec<usize> {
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
    if points.is_empty() {
        return Vec::new();
    }
    let last = points.len() - 1;
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[last] = true;
    mark(points, 0, last, tolerance, &mut keep);
    (0..points.len()).filter(|&i| keep[i]).collect()
}

/// How much the path turns at a point, measured from `k` points before to
/// `k` after, in radians, signed. None too near an open path's end.
fn turn_at(points: &[Vec2], closed: bool, i: usize, k: usize) -> Option<f32> {
    let n = points.len();
    let (before, after) = if closed {
        if 2 * k >= n {
            return None;
        }
        ((i + n - k) % n, (i + k) % n)
    } else {
        if i < k || i + k >= n {
            return None;
        }
        (i - k, i + k)
    };
    let (incoming, outgoing) = (sub(points[i], points[before]), sub(points[after], points[i]));
    Some(cross(incoming, outgoing).atan2(dot(incoming, outgoing)))
}

/// A straight line through points: their middle, its direction, and how far
/// the furthest point is off it. None for fewer than two points.
fn fit_line(points: &[Vec2]) -> Option<(Vec2, Vec2, f32)> {
    if points.len() < 2 {
        return None;
    }
    let n = points.len() as f32;
    let middle = scale(points.iter().fold([0.0, 0.0], |sum, &p| add(sum, p)), 1.0 / n);
    let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
    for &p in points {
        let d = sub(p, middle);
        xx += d[0] * d[0];
        xy += d[0] * d[1];
        yy += d[1] * d[1];
    }
    let angle = 0.5 * (2.0 * xy).atan2(xx - yy);
    let direction = [angle.cos(), angle.sin()];
    let furthest = points.iter().map(|&p| cross(sub(p, middle), direction).abs()).fold(0.0, f32::max);
    Some((middle, direction, furthest))
}

/// A corner of a stroke, and how much of the path either side of it thinning
/// rounded off.
struct Corner {
    at: usize,
    point: Vec2,
    cut_before: usize,
    cut_after: usize,
}

/// Where a path turns a corner, and where exactly the corner is.
///
/// A corner turns at least `settings.corner` within a stroke width, and either
/// has straight lines leading into and out of it, or makes its turn within a
/// few pixels. A curve, however tight, does neither: it keeps curving either
/// side. Thinning rounds corners off - the point of a V most of all - so a
/// corner between straight lines is put back where those lines would meet,
/// and the rounded stretch between them is cut out.
fn find_corners(path: &[Vec2], closed: bool, k: usize, w: f32, settings: &Settings) -> Vec<Corner> {
    let n = path.len();
    let near = ((0.2 * w).round() as usize).max(2);
    let wide: Vec<Option<f32>> = (0..n).map(|i| turn_at(path, closed, i, k)).collect();
    let straight: Vec<bool> = wide.iter().map(|t| t.is_some_and(|t| t.abs() <= settings.straight.to_radians())).collect();
    let corner_angle = settings.corner.to_radians();
    let fit_tolerance = (0.05 * w).max(0.6);
    // How much of each side to fit, and the least.
    let longest = ((2.0 * w).round() as usize).max(3);
    let fewest = ((0.5 * settings.min_straight * w).round() as usize).max(3);
    let index = |i: usize, offset: i64| -> Option<usize> {
        let j = i as i64 + offset;
        if closed {
            Some(j.rem_euclid(n as i64) as usize)
        } else {
            (0..n as i64).contains(&j).then_some(j as usize)
        }
    };
    // The straight stretch nearest the corner on one side, and how far off it
    // starts - no further than `farthest`.
    let side = |i: usize, step: i64, farthest: usize| -> Option<(Vec<Vec2>, usize)> {
        let gap = (1..=farthest).find(|&o| index(i, step * o as i64).is_some_and(|j| straight[j]))?;
        let points: Vec<Vec2> = (gap..gap + longest)
            .map_while(|o| index(i, step * o as i64).filter(|&j| straight[j]).map(|j| path[j]))
            .collect();
        (points.len() >= fewest).then_some((points, gap))
    };

    let mut corners = Vec::new();
    for i in 0..n {
        let Some(turn) = wide[i].map(f32::abs) else { continue };
        if turn < corner_angle {
            continue;
        }
        // The sharpest point of the turn, the first one if level.
        let sharpest = (-(k as i64)..=k as i64).filter(|&o| o != 0).all(|o| {
            index(i, o)
                .and_then(|j| wide[j])
                .is_none_or(|other| other.abs() < turn || (other.abs() == turn && o > 0))
        });
        if !sharpest {
            continue;
        }
        // Thinning rounds a corner off over about its radius / tan(half the
        // angle between its sides): half a stroke width for a right angle, more
        // for the point of a V. Only a corner is straight again so soon - a
        // curve, however tight, is not.
        // The whole turn, measured from out past any rounding.
        let whole = turn_at(path, closed, i, k + (1.5 * w).round() as usize).map_or(turn, |t| t.abs().max(turn));
        let between = (std::f32::consts::PI - whole).max(0.1);
        let farthest = k + ((0.5 * w) / (0.5 * between).tan()).min(2.0 * w).ceil() as usize;
        let rebuilt = match (side(i, -1, farthest), side(i, 1, farthest)) {
            (Some((before, cut_before)), Some((after, cut_after))) => {
                match (fit_line(&before), fit_line(&after)) {
                    (Some((p, d, off_p)), Some((q, e, off_q))) if off_p <= fit_tolerance && off_q <= fit_tolerance => {
                        let denominator = cross(d, e);
                        (denominator.abs() >= 10f32.to_radians().sin())
                            .then(|| add(p, scale(d, cross(sub(q, p), e) / denominator)))
                            .filter(|&m| length(sub(m, path[i])) <= 2.0 * w)
                            .map(|point| Corner { at: i, point, cut_before, cut_after })
                    }
                    _ => None,
                }
            }
            _ => None,
        };
        let at_point = turn_at(path, closed, i, near).is_some_and(|t| t.abs() >= 0.5 * turn);
        match rebuilt {
            Some(corner) => corners.push(corner),
            None if at_point => corners.push(Corner { at: i, point: path[i], cut_before: 1, cut_after: 1 }),
            None => {}
        }
    }
    corners
}

/// Straight runs, and curves between them, along a stretch of stroke between
/// two corners or ends: the points it needs, the first and last included.
/// Ends and the ends of straight runs are corner points; curve points only
/// fill in curves.
fn shape_piece(piece: &[Vec2], w: f32, settings: &Settings) -> Vec<(Vec2, bool)> {
    let path = resample(piece, false, 1.0);
    let n = path.len();
    if n < 3 {
        return vec![(path[0], false), (path[n - 1], false)];
    }
    let k = ((0.5 * w).round() as usize).max(2);
    let straight_angle = settings.straight.to_radians();
    let straight: Vec<bool> = (0..n)
        .map(|i| turn_at(&path, false, i, k).is_some_and(|t| t.abs() <= straight_angle))
        .collect();
    let min_run = ((settings.min_straight * w).round() as usize).max(2);
    let tolerance = (settings.tolerance * w).max(0.3);

    let mut vertices: Vec<(usize, bool)> = vec![(0, false)];
    let push = |index: usize, smooth: bool, vertices: &mut Vec<(usize, bool)>| {
        if vertices.last().is_none_or(|&(previous, _)| previous != index) {
            vertices.push((index, smooth));
        }
    };
    let mut cursor = 0;
    let mut i = 0;
    while i < n {
        if !straight[i] {
            i += 1;
            continue;
        }
        let start = i;
        while i < n && straight[i] {
            i += 1;
        }
        let end = i - 1;
        if end + 1 - start < min_run {
            continue;
        }
        for index in curve_points(&path[cursor..=start], tolerance) {
            push(cursor + index, true, &mut vertices);
        }
        push(start, false, &mut vertices);
        push(end, false, &mut vertices);
        cursor = end;
    }
    for index in curve_points(&path[cursor..], tolerance) {
        push(cursor + index, true, &mut vertices);
    }
    push(n - 1, false, &mut vertices);
    vertices.into_iter().map(|(index, smooth)| (path[index], smooth)).collect()
}

/// Turns a stroke's traced line into the editor's points: a corner wherever
/// it turns one (see `find_corners`), a corner at each end of every straight
/// run, and curve points only along curves.
fn shape_stroke(points: &[Vec2], closed: bool, w: f32, settings: &Settings) -> Vec<StrokePoint> {
    let path = resample(points, closed, 1.0);
    let n = path.len();
    if n < 3 {
        return path.into_iter().map(|p| StrokePoint { x: p[0], y: p[1], smooth: false }).collect();
    }
    let k = ((0.5 * w).round() as usize).max(2);
    let corners = find_corners(&path, closed, k, w, settings);
    let straight_angle = settings.straight.to_radians();

    // The stroke in pieces from corner to corner, each corner put where it
    // belongs and the stretch thinning rounded off either side of it left out.
    let mut pieces: Vec<Vec<Vec2>> = Vec::new();
    if closed {
        if corners.is_empty() {
            let rounded: Vec<Vec2> = path.clone();
            // A loop with no corners may still have straight runs: lay it out
            // from the start of one, if so, so it is shaped like any piece.
            let straight: Vec<bool> = (0..n)
                .map(|i| turn_at(&rounded, true, i, k).is_some_and(|t| t.abs() <= straight_angle))
                .collect();
            let min_run = ((settings.min_straight * w).round() as usize).max(2);
            let start = (0..n).find(|&i| !straight[(i + n - 1) % n] && (0..min_run).all(|o| straight[(i + o) % n]));
            let Some(start) = start else {
                let tolerance = (settings.tolerance * w).max(0.3);
                return simplify_loop(&rounded, tolerance)
                    .into_iter()
                    .map(|i| StrokePoint { x: rounded[i][0], y: rounded[i][1], smooth: true })
                    .collect();
            };
            pieces.push((0..=n).map(|o| rounded[(start + o) % n]).collect());
        } else {
            for (j, corner) in corners.iter().enumerate() {
                let next = &corners[(j + 1) % corners.len()];
                let mut gap = (next.at + n - corner.at) % n;
                if gap == 0 {
                    gap = n;
                }
                let mut piece = vec![corner.point];
                if gap > corner.cut_after + next.cut_before {
                    piece.extend((corner.cut_after..=gap - next.cut_before).map(|o| path[(corner.at + o) % n]));
                }
                piece.push(next.point);
                pieces.push(piece);
            }
        }
    } else {
        // Each anchor: where it is on the path, where it goes, and how much is cut either side.
        let mut anchors = vec![(0usize, path[0], 0usize, 0usize)];
        for corner in &corners {
            let (last_at, _, _, last_after) = *anchors.last().unwrap();
            if corner.at > last_at + last_after && corner.at + corner.cut_after < n - 1 {
                anchors.push((corner.at, corner.point, corner.cut_before, corner.cut_after));
            }
        }
        anchors.push((n - 1, path[n - 1], 0, 0));
        for pair in anchors.windows(2) {
            let ((from, start, _, cut_from), (to, end, cut_to, _)) = (pair[0], pair[1]);
            let mut piece = vec![start];
            let (first, last) = (from + cut_from.max(1), to.saturating_sub(cut_to.max(1)));
            if first <= last {
                piece.extend_from_slice(&path[first..=last]);
            }
            piece.push(end);
            pieces.push(piece);
        }
    }

    let mut vertices: Vec<(Vec2, bool)> = Vec::new();
    for piece in &pieces {
        let shaped = shape_piece(piece, w, settings);
        let skip = usize::from(!vertices.is_empty());
        vertices.extend(shaped.into_iter().skip(skip));
    }
    if closed {
        // The last piece ends where the first began.
        vertices.pop();
    }

    // A corner point with straight lines either side and hardly a turn is no corner.
    loop {
        let count = vertices.len();
        let removable = (0..count).find(|&v| {
            let end = !closed && (v == 0 || v + 1 == count);
            if end || count <= if closed { 3 } else { 2 } || vertices[v].1 {
                return false;
            }
            let (before, after) = (vertices[(v + count - 1) % count], vertices[(v + 1) % count]);
            if before.1 || after.1 {
                return false;
            }
            let (incoming, outgoing) = (sub(vertices[v].0, before.0), sub(after.0, vertices[v].0));
            cross(incoming, outgoing).atan2(dot(incoming, outgoing)).abs() < 0.5 * straight_angle
        });
        match removable {
            Some(v) => {
                vertices.remove(v);
            }
            None => break,
        }
    }

    vertices.into_iter().map(|(p, smooth)| StrokePoint { x: p[0], y: p[1], smooth }).collect()
}

/// The points a curve between two kept points needs in between, by index
/// into `points`: not its ends, which the caller places.
fn curve_points(points: &[Vec2], tolerance: f32) -> Vec<usize> {
    if points.len() < 3 {
        return Vec::new();
    }
    let kept = simplify(points, tolerance);
    kept[1..kept.len() - 1].to_vec()
}

/// `simplify` for a loop, split at the point furthest from its start.
fn simplify_loop(points: &[Vec2], tolerance: f32) -> Vec<usize> {
    let n = points.len();
    let far = (1..n)
        .max_by(|&a, &b| length(sub(points[a], points[0])).total_cmp(&length(sub(points[b], points[0]))))
        .unwrap_or(0);
    let mut kept = simplify(&points[..=far], tolerance);
    let mut back: Vec<Vec2> = points[far..].to_vec();
    back.push(points[0]);
    let back_kept = simplify(&back, tolerance);
    kept.pop();
    kept.extend(back_kept[..back_kept.len() - 1].iter().map(|&i| far + i));
    kept
}

/// The centre-line strokes of the letters in `ink`, whose strokes are about
/// `stroke_width` pixels wide.
pub fn strokes(ink: &Bitmap, stroke_width: f32, settings: &Settings) -> Vec<Stroke> {
    let w = stroke_width.max(1.0);
    let line = thin(ink);
    let radii = Radii::new(ink);
    let mut graph = read_graph(&line);
    prune(&mut graph, &radii, settings, w);
    merge_close_junctions(&mut graph, (settings.merge * w).max(2.0));
    smooth_lines(&mut graph, settings.smoothing * w);

    let reach = (settings.reach * w).max(3.0);
    let partner = pair_ends(&graph, reach, settings.straight_through.to_radians().cos());
    rebuild_junctions(&mut graph, &partner, &radii, settings, w);
    let mut paths = chain(&graph, &partner);
    paths.extend(graph.loops.iter().map(|points| (points.clone(), true)));

    let mut found: Vec<Stroke> = paths
        .into_iter()
        .filter(|(points, _)| points.len() >= 2)
        .map(|(points, closed)| {
            let shaped = shape_stroke(&points, closed, w, settings);
            Stroke { closed: closed && shaped.len() >= 3, points: shaped }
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

    /// Ink within `half` of the segment from `a` to `b`: a stroke with round ends.
    fn stroke(a: Vec2, b: Vec2, half: f32) -> impl Fn(i64, i64) -> bool {
        move |x, y| distance_to_segment([x as f32 + 0.5, y as f32 + 0.5], a, b) <= half
    }

    fn span(stroke: &Stroke, axis: usize) -> f32 {
        let values: Vec<f32> = stroke.points.iter().map(|p| if axis == 0 { p.x } else { p.y }).collect();
        values.iter().copied().fold(f32::MIN, f32::max) - values.iter().copied().fold(f32::MAX, f32::min)
    }

    fn trace(bitmap: &Bitmap, w: f32) -> Vec<Stroke> {
        strokes(bitmap, w, &Settings::default())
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
    fn the_distance_map_measures_half_a_strokes_width_at_its_middle() {
        let radii = Radii::new(&draw(60, 20, bar(5, 55, 6, 13)));
        assert!((radii.at([30.5, 9.5]) - 3.5).abs() < 0.6, "{}", radii.at([30.5, 9.5]));
    }

    #[test]
    fn a_bar_is_one_straight_stroke_along_its_middle() {
        let found = trace(&draw(60, 20, bar(5, 55, 6, 13)), 7.0);
        assert_eq!(found.len(), 1);
        let stroke = &found[0];
        assert!(!stroke.closed);
        assert_eq!(stroke.points.len(), 2, "{stroke:?}");
        assert!(stroke.points.iter().all(|p| (p.y - 9.5).abs() < 1.0 && !p.smooth));
        assert!(span(stroke, 0) > 40.0);
    }

    #[test]
    fn a_thick_square_ended_bar_has_no_prongs_at_its_ends() {
        let found = trace(&draw(80, 30, bar(5, 75, 7, 21)), 14.0);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].points.len(), 2, "{found:?}");
        assert!(found[0].points.iter().all(|p| (p.y - 14.0).abs() < 1.0));
    }

    #[test]
    fn a_ring_is_one_closed_stroke_of_curve_points() {
        // At the size letters are traced at: strokes about 14 pixels wide.
        let ring = |x: i64, y: i64| {
            let d = ((x as f32 + 0.5 - 60.0).powi(2) + (y as f32 + 0.5 - 60.0).powi(2)).sqrt();
            (38.0..52.0).contains(&d)
        };
        let found = trace(&draw(120, 120, ring), 14.0);
        assert_eq!(found.len(), 1);
        let stroke = &found[0];
        assert!(stroke.closed);
        assert!(stroke.points.len() >= 6);
        assert!(stroke.points.iter().all(|p| p.smooth), "{stroke:?}");
        for p in &stroke.points {
            let r = ((p.x - 60.0).powi(2) + (p.y - 60.0).powi(2)).sqrt();
            assert!((43.5..46.5).contains(&r), "{r}");
        }
    }

    #[test]
    fn a_t_is_its_straight_bar_and_a_stem_that_meets_it_square() {
        let t = |x, y| bar(5, 55, 5, 11)(x, y) || bar(27, 33, 5, 55)(x, y);
        let found = trace(&draw(60, 60, t), 6.0);
        assert_eq!(found.len(), 2, "{found:?}");
        let across = found.iter().find(|s| span(s, 0) > 40.0).expect("the bar, in one stroke");
        assert_eq!(across.points.len(), 2, "{across:?}");
        assert!(span(across, 1) < 1.0);
        let down = found.iter().find(|s| span(s, 1) > 35.0).expect("the stem");
        assert_eq!(down.points.len(), 2, "{down:?}");
        assert!(span(down, 0) < 1.0);
        // The stem runs right up to the bar's line.
        let top = down.points.iter().map(|p| p.y).fold(f32::MAX, f32::min);
        assert!((top - across.points[0].y).abs() < 1.0, "{top} {:?}", across.points);
    }

    #[test]
    fn a_plus_is_two_straight_strokes_crossing() {
        let plus = |x, y| bar(5, 55, 27, 33)(x, y) || bar(27, 33, 5, 55)(x, y);
        let found = trace(&draw(60, 60, plus), 6.0);
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.iter().any(|s| span(s, 0) > 40.0 && span(s, 1) < 1.0));
        assert!(found.iter().any(|s| span(s, 1) > 40.0 && span(s, 0) < 1.0));
    }

    #[test]
    fn an_l_turns_one_sharp_corner_where_its_centre_lines_meet() {
        let l = |x, y| bar(10, 16, 5, 55)(x, y) || bar(10, 50, 49, 55)(x, y);
        let found = trace(&draw(60, 60, l), 6.0);
        assert_eq!(found.len(), 1, "{found:?}");
        let points = &found[0].points;
        assert_eq!(points.len(), 3, "{points:?}");
        assert!(points.iter().all(|p| !p.smooth));
        let corner = points[1];
        assert!((corner.x - 13.0).abs() < 1.0 && (corner.y - 52.0).abs() < 1.0, "{corner:?}");
    }

    #[test]
    fn a_v_comes_to_its_point_without_a_spike_past_it() {
        let v = |x, y| stroke([12.0, 6.0], [30.0, 46.0], 3.5)(x, y) || stroke([48.0, 6.0], [30.0, 46.0], 3.5)(x, y);
        let found = trace(&draw(60, 60, v), 7.0);
        assert_eq!(found.len(), 1, "{found:?}");
        let points = &found[0].points;
        assert_eq!(points.len(), 3, "{points:?}");
        let bottom = points.iter().map(|p| p.y).fold(f32::MIN, f32::max);
        assert!((bottom - 46.0).abs() < 1.5, "{points:?}");
        assert!((points[1].x - 30.0).abs() < 1.0, "{points:?}");
    }

    #[test]
    fn a_serif_foot_is_kept_as_a_crossbar_its_stem_meets() {
        let serifed = |x, y| bar(26, 34, 5, 50)(x, y) || bar(16, 44, 44, 50)(x, y);
        let found = trace(&draw(60, 60, serifed), 8.0);
        assert_eq!(found.len(), 2, "{found:?}");
        let foot = found.iter().find(|s| span(s, 0) > 15.0).expect("the serif foot");
        assert!(span(foot, 1) < 1.0, "{foot:?}");
        let stem = found.iter().find(|s| span(s, 1) > 30.0).expect("the stem");
        assert!(span(stem, 0) < 1.0, "{stem:?}");
        let bottom = stem.points.iter().map(|p| p.y).fold(f32::MIN, f32::max);
        assert!((bottom - foot.points[0].y).abs() < 1.0, "{stem:?} {foot:?}");
    }

    #[test]
    fn serifs_can_be_cut_off_instead() {
        let serifed = |x, y| bar(26, 34, 5, 50)(x, y) || bar(16, 44, 44, 50)(x, y);
        let settings = Settings { fork: 1.7, ..Settings::default() };
        let found = strokes(&draw(60, 60, serifed), 8.0, &settings);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(span(&found[0], 0) < 1.0);
    }

    #[test]
    fn a_d_is_a_straight_stem_and_a_curved_bowl() {
        let d = |x: i64, y: i64| {
            let r = ((x as f32 + 0.5 - 16.0).powi(2) + (y as f32 + 0.5 - 30.0).powi(2)).sqrt();
            bar(10, 17, 5, 55)(x, y) || (x >= 16 && (18.0..25.0).contains(&r))
        };
        let found = trace(&draw(50, 60, d), 7.0);
        let points: Vec<&StrokePoint> = found.iter().flat_map(|s| &s.points).collect();
        let straight_stem = found.iter().any(|s| {
            let n = s.points.len();
            (0..n).any(|i| {
                let (a, b) = (s.points[i], s.points[(i + 1) % n]);
                (s.closed || i + 1 < n) && !a.smooth && !b.smooth && (a.x - b.x).abs() < 1.0 && (a.y - b.y).abs() > 30.0
            })
        });
        assert!(straight_stem, "{found:?}");
        assert!(points.iter().filter(|p| p.smooth && p.x > 30.0).count() >= 2, "{found:?}");
    }

    #[test]
    fn an_arch_curving_down_into_a_straight_leg_stays_a_curve() {
        // An n's shoulder: a half ring from the top of one stem to the other.
        let n = |x: i64, y: i64| {
            let r = ((x as f32 + 0.5 - 50.0).powi(2) + (y as f32 + 0.5 - 50.0).powi(2)).sqrt();
            bar(23, 37, 50, 110)(x, y) || bar(63, 77, 50, 110)(x, y) || (y < 51 && (13.0..27.0).contains(&r))
        };
        let found = trace(&draw(100, 120, n), 14.0);
        let curve_points: Vec<&StrokePoint> = found.iter().flat_map(|s| &s.points).filter(|p| p.smooth).collect();
        assert!(curve_points.len() >= 3, "{found:?}");
        // Along the top of the arch, not cut across by a straight line.
        let top = found.iter().flat_map(|s| &s.points).map(|p| p.y).fold(f32::MAX, f32::min);
        assert!((top - 30.0).abs() < 2.0, "{found:?}");
    }

    #[test]
    fn a_serif_bump_is_pruned_rather_than_left_as_a_stub() {
        let with_bump = |x, y| bar(5, 55, 20, 27)(x, y) || bar(28, 32, 27, 30)(x, y);
        let found = trace(&draw(60, 40, with_bump), 7.0);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(span(&found[0], 1) < 1.5);
    }

    #[test]
    fn a_short_arm_off_a_stem_is_kept() {
        let r = |x, y| bar(26, 34, 8, 55)(x, y) || bar(34, 48, 14, 20)(x, y);
        let found = trace(&draw(60, 60, r), 8.0);
        let reach = found.iter().flat_map(|s| &s.points).map(|p| p.x).fold(f32::MIN, f32::max);
        assert!(reach > 42.0, "{found:?}");
    }

    #[test]
    fn the_bar_of_a_bold_t_is_not_taken_for_a_serif() {
        // Arms a little over twice the stroke width either side of the stem.
        let t = |x, y| bar(10, 50, 5, 13)(x, y) || bar(26, 34, 5, 55)(x, y);
        let found = trace(&draw(60, 60, t), 8.0);
        assert!(found.iter().any(|s| span(s, 0) > 28.0), "{found:?}");
    }

    #[test]
    fn a_dot_becomes_a_short_dash() {
        let dot = |x: i64, y: i64| ((x as f32 - 10.0).powi(2) + (y as f32 - 10.0).powi(2)).sqrt() <= 3.0;
        let found = trace(&draw(20, 20, dot), 6.0);
        assert_eq!(found.len(), 1, "{found:?}");
        let dash = &found[0];
        assert_eq!(dash.points.len(), 2);
        assert!(span(dash, 0) > 0.5 && span(dash, 0) < 6.0);
        assert!(dash.points.iter().all(|p| (p.x - 10.5).abs() < 3.0 && (p.y - 10.5).abs() < 1.0));
    }

    #[test]
    fn a_big_solid_dot_becomes_a_dash_too() {
        let bullet = |x: i64, y: i64| ((x as f32 - 20.0).powi(2) + (y as f32 - 20.0).powi(2)).sqrt() <= 10.0;
        let found = trace(&draw(40, 40, bullet), 10.0);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].points.len(), 2);
        assert!(found[0].points.iter().all(|p| (p.x - 20.5).abs() < 4.0 && (p.y - 20.5).abs() < 1.0));
    }

    #[test]
    fn strokes_come_left_to_right() {
        let two = |x, y| bar(40, 46, 5, 40)(x, y) || bar(10, 16, 5, 40)(x, y);
        let found = trace(&draw(60, 50, two), 6.0);
        assert_eq!(found.len(), 2);
        assert!(found[0].points[0].x < found[1].points[0].x);
    }
}
