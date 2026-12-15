import { MIN_AREA_POINTS, MIN_LINE_POINTS, type Point, type Shape, type Vertex, type VertexRef } from "./types";

/** Curves are drawn as straight runs about this long - far finer than a pen line. */
const CURVE_STEP_MM = 0.25;
/** Cap on runs per span, so one long span does not become hundreds of points. */
const MAX_STEPS_PER_SPAN = 64;
/** Neighbours closer than this give a curve point no direction to follow. */
const COINCIDENT = 1e-6;

/** Millimetres to the micron: finer than any pen, and it keeps project files readable. */
export function round3(value: number): number {
    return Math.round(value * 1000) / 1000;
}

export function roundPoint(point: Point): Point {
    return { x: round3(point.x), y: round3(point.y) };
}

export function distance(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Just where a vertex is - what pens and patterns need. */
function position(p: Point): Point {
    return { x: p.x, y: p.y };
}

/** The vertex as a curve point or a corner. Corners carry no flag, which keeps files small. */
export function withSmooth(vertex: Point, smooth: boolean): Vertex {
    return smooth ? { x: vertex.x, y: vertex.y, smooth: true } : { x: vertex.x, y: vertex.y };
}

/** The points a shape is edited by: an area's rings, or a line's points as its only ring. */
export function shapeRings(shape: Shape): Vertex[][] {
    return shape.kind === "area" ? shape.rings : [shape.points];
}

/** Whether the shape's rings join their last point back to their first. */
export function isClosed(shape: Shape): boolean {
    return shape.kind === "area" || shape.closed;
}

/** The same shape with new rings. */
export function withRings(shape: Shape, rings: Vertex[][]): Shape {
    return shape.kind === "area"
        ? { ...shape, rings }
        : { ...shape, points: rings[0] ?? [] };
}

export function isValidVertex(shape: Shape, ref: VertexRef): boolean {
    const ring = shapeRings(shape)[ref.ring];
    return !!ring && ref.index >= 0 && ref.index < ring.length;
}

/**
 * The Bezier control point leaving `from` along its span towards `to`.
 *
 * `beyond` is the vertex on the far side of `from`, given only when `from` is
 * a curve point that has a neighbour there. The control point then follows
 * the centripetal Catmull-Rom tangent through the three points, in Bezier form
 * (Yuksel et al.), so the path runs through `from` without a kink and does not
 * overshoot or loop at tight turns - which is where letters have them.
 *
 * Without one - a corner, or the end of an open path - the span leaves `from`
 * heading straight for `to`. Between two corners that is a straight segment;
 * beside a curve point it is a curve that starts out straight.
 */
function controlPoint(from: Point, to: Point, beyond: Point | null): Point {
    const straight = { x: from.x + (to.x - from.x) / 3, y: from.y + (to.y - from.y) / 3 };
    if (!beyond) return straight;

    // Centripetal knot intervals: square roots of the chord lengths.
    const before = Math.sqrt(distance(beyond, from));
    const span = Math.sqrt(distance(from, to));
    if (before < COINCIDENT || span < COINCIDENT) return straight;

    const a = before * before;
    const b = span * span;
    const c = 2 * a + 3 * before * span + b;
    const k = 3 * before * (before + span);
    return {
        x: (a * to.x - b * beyond.x + c * from.x) / k,
        y: (a * to.y - b * beyond.y + c * from.y) / k,
    };
}

function cubicAt(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
    const u = 1 - t;
    const w0 = u * u * u;
    const w1 = 3 * u * u * t;
    const w2 = 3 * u * t * t;
    const w3 = t * t * t;
    return {
        x: w0 * p0.x + w1 * c1.x + w2 * c2.x + w3 * p3.x,
        y: w0 * p0.y + w1 * c1.y + w2 * c2.y + w3 * p3.y,
    };
}

interface Span {
    from: Vertex;
    to: Vertex;
    /** The vertex before `from`, when `from` is a curve point that has one. */
    before: Vertex | null;
    /** The vertex after `to`, when `to` is a curve point that has one. */
    after: Vertex | null;
}

/** Span `i` of a ring - from vertex i to the next - and what shapes it. */
function spanAt(vertices: Vertex[], closed: boolean, i: number): Span {
    const n = vertices.length;
    const j = (i + 1) % n;
    const from = vertices[i];
    const to = vertices[j];
    // The ends of an open path have nothing past them, so they act as corners.
    return {
        from,
        to,
        before: from.smooth && (closed || i > 0) ? vertices[(i - 1 + n) % n] : null,
        after: to.smooth && (closed || j < n - 1) ? vertices[(j + 1) % n] : null,
    };
}

function spanCount(vertices: Vertex[], closed: boolean): number {
    if (vertices.length < 2) return 0;
    return closed ? vertices.length : vertices.length - 1;
}

/** Whether span `i` bends: it does unless both of its ends are corners. */
export function isCurvedSpan(vertices: Vertex[], closed: boolean, i: number): boolean {
    const span = spanAt(vertices, closed, i);
    return !!span.before || !!span.after;
}

/**
 * The path through a ring of vertices, span by span. Span `i` runs from vertex
 * `i` to the next, as a polyline including both ends: just the two ends when
 * it is straight, finely divided when it curves.
 */
export function pathSpans(vertices: Vertex[], closed: boolean): Point[][] {
    const spans: Point[][] = [];
    for (let i = 0; i < spanCount(vertices, closed); i++) {
        const { from, to, before, after } = spanAt(vertices, closed, i);
        if (!before && !after) {
            spans.push([position(from), position(to)]);
            continue;
        }

        const c1 = controlPoint(from, to, before);
        const c2 = controlPoint(to, from, after);
        const length = distance(from, c1) + distance(c1, c2) + distance(c2, to);
        const steps = Math.min(MAX_STEPS_PER_SPAN, Math.max(1, Math.ceil(length / CURVE_STEP_MM)));

        const points = [position(from)];
        for (let s = 1; s < steps; s++) points.push(cubicAt(from, c1, c2, to, s / steps));
        points.push(position(to));
        spans.push(points);
    }
    return spans;
}

/**
 * The path through the vertices as one polyline - what the pen follows.
 *
 * It passes through every vertex exactly, so a point placed on the artwork
 * stays on it; only the spans between points bend. A closed ring does not
 * repeat its first point at the end - rings close implicitly.
 */
export function curvePath(vertices: Vertex[], closed: boolean): Point[] {
    if (!vertices.some((v) => v.smooth)) return vertices.map(position);
    const spans = pathSpans(vertices, closed);
    if (spans.length === 0) return vertices.map(position);

    const out: Point[] = [spans[0][0]];
    for (const span of spans) {
        for (let k = 1; k < span.length; k++) out.push(span[k]);
    }
    if (closed) out.pop();
    return out;
}

/** The paths the pen follows for a shape, one per ring. */
export function shapePaths(shape: Shape): Point[][] {
    const closed = isClosed(shape);
    return shapeRings(shape).map((ring) => curvePath(ring, closed));
}

/**
 * The shapes lying wholly inside the rectangle between two corners, curves
 * and all - a box dragged round them selects them, and nothing it only clips.
 */
export function shapesInside(shapes: Shape[], a: Point, b: Point): string[] {
    const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const inside = (p: Point) => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
    return shapes
        .filter((shape) => {
            const paths = shapePaths(shape);
            return paths.some((path) => path.length > 0) && paths.every((path) => path.every(inside));
        })
        .map((shape) => shape.id);
}

/** How many of the shape's points are curve points, and how many points it has. */
export function curveCount(shape: Shape): { curves: number; points: number } {
    let curves = 0;
    let points = 0;
    for (const ring of shapeRings(shape)) {
        points += ring.length;
        for (const vertex of ring) if (vertex.smooth) curves++;
    }
    return { curves, points };
}

/** The shape with one point made a curve point or a corner. */
export function setVertexSmooth(shape: Shape, ref: VertexRef, smooth: boolean): Shape {
    return withRings(shape, shapeRings(shape).map((ring, r) =>
        r === ref.ring ? ring.map((vertex, i) => (i === ref.index ? withSmooth(vertex, smooth) : vertex)) : ring
    ));
}

/** The shape with every point made a curve point, or every point a corner. */
export function setAllSmooth(shape: Shape, smooth: boolean): Shape {
    return withRings(shape, shapeRings(shape).map((ring) => ring.map((vertex) => withSmooth(vertex, smooth))));
}

/** Moves one point, keeping whether it is a curve point or a corner. */
export function moveVertex(shape: Shape, ref: VertexRef, to: Point): Shape {
    const rings = shapeRings(shape).map((ring, r) =>
        r === ref.ring ? ring.map((vertex, i) => (i === ref.index ? { ...vertex, x: to.x, y: to.y } : vertex)) : ring
    );
    return withRings(shape, rings);
}

/** Inserts `point` so that it becomes vertex `ref.index` of ring `ref.ring`. */
export function insertVertex(shape: Shape, ref: VertexRef, point: Vertex): Shape {
    const rings = shapeRings(shape).map((ring, r) =>
        r === ref.ring ? [...ring.slice(0, ref.index), point, ...ring.slice(ref.index)] : ring
    );
    return withRings(shape, rings);
}

/**
 * The shape without one of its points, or null when nothing worth keeping is
 * left.
 *
 * A hole too small to enclose anything goes altogether; a boundary or line too
 * small to draw takes the shape with it. A loop down to two points becomes an
 * open line rather than a stroke that doubles back on itself.
 */
export function removeVertex(shape: Shape, ref: VertexRef): Shape | null {
    const min = shape.kind === "area" ? MIN_AREA_POINTS : MIN_LINE_POINTS;
    const source = shapeRings(shape);
    const rings: Vertex[][] = [];

    for (let r = 0; r < source.length; r++) {
        if (r !== ref.ring) {
            rings.push(source[r]);
            continue;
        }
        const remaining = source[r].filter((_, i) => i !== ref.index);
        if (remaining.length >= min) {
            rings.push(remaining);
        } else if (r === 0) {
            return null;
        }
    }

    const result = withRings(shape, rings);
    if (result.kind === "line" && result.closed && result.points.length < MIN_AREA_POINTS) {
        return { ...result, closed: false };
    }
    return result;
}

export function translateShape(shape: Shape, dx: number, dy: number): Shape {
    return withRings(
        shape,
        shapeRings(shape).map((ring) => ring.map((v) => ({ ...v, x: round3(v.x + dx), y: round3(v.y + dy) })))
    );
}

/** Cuts `ring` out of an area as a hole. Lines have nothing to cut. */
export function addHole(shape: Shape, ring: Vertex[]): Shape {
    return shape.kind === "area" ? { ...shape, rings: [...shape.rings, ring] } : shape;
}

export function closestOnSegment(p: Point, a: Point, b: Point): { point: Point; distance: number } {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
    const point = { x: a.x + dx * t, y: a.y + dy * t };
    return { point, distance: distance(p, point) };
}

export interface SegmentHit {
    ring: number;
    /** Where a point inserted on this span would go. */
    index: number;
    /** The nearest point on the path. */
    point: Point;
    distance: number;
    /** Whether the span bends, so a point added to it should keep it curving. */
    curved: boolean;
}

/**
 * The span of a shape's path nearest `p`, for adding a point there. Measured
 * to the path as drawn, curves and all, not to the straight line between the
 * span's points.
 */
export function nearestSegment(shape: Shape, p: Point): SegmentHit | null {
    const closed = isClosed(shape);
    const rings = shapeRings(shape);
    let best: SegmentHit | null = null;

    for (let r = 0; r < rings.length; r++) {
        const spans = pathSpans(rings[r], closed);
        for (let i = 0; i < spans.length; i++) {
            const span = spans[i];
            for (let k = 0; k + 1 < span.length; k++) {
                const hit = closestOnSegment(p, span[k], span[k + 1]);
                if (!best || hit.distance < best.distance) {
                    best = {
                        ring: r,
                        index: i + 1,
                        point: hit.point,
                        distance: hit.distance,
                        curved: isCurvedSpan(rings[r], closed, i),
                    };
                }
            }
        }
    }
    return best;
}

/** Whether `p` lies inside the region the rings enclose, by the even-odd rule. */
export function pointInRings(p: Point, rings: Point[][]): boolean {
    let inside = false;
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i];
            const b = ring[j];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
                inside = !inside;
            }
        }
    }
    return inside;
}
