import {
    MIN_AREA_POINTS, MIN_LINE_POINTS, type HandleSide, type Point, type Shape, type Vertex, type VertexRef,
} from "./types";

/**
 * Paths as a pen tool makes them: anchors joined by cubic Bezier segments,
 * shaped by the anchors' handles (see `Vertex`).
 *
 * The editor draws them exactly, as SVG curves. Everything else - the DXF,
 * fill patterns, the image mask, hit testing - works from them flattened into
 * polylines within `FLATTEN_MM` of the curve.
 */

/** How far a flattened curve may stray from the true one, in mm: far finer than any pen. */
const FLATTEN_MM = 0.01;
/** Cap on straight pieces per segment. */
const MAX_STEPS_PER_SPAN = 200;
/** Handles shorter than this are no handle at all. */
const NO_HANDLE = 1e-6;
/** Neighbours closer than this give a curve point no direction to follow. */
const COINCIDENT = 1e-6;

/** Millimetres to the micron: finer than any pen, and it keeps project files readable. */
export function round3(value: number): number {
    // Adding 0 turns -0 into 0.
    return Math.round(value * 1000) / 1000 + 0;
}

export function roundPoint(point: Point): Point {
    return { x: round3(point.x), y: round3(point.y) };
}

export function distance(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function add(a: Point, b: Point): Point {
    return { x: a.x + b.x, y: a.y + b.y };
}

function sub(a: Point, b: Point): Point {
    return { x: a.x - b.x, y: a.y - b.y };
}

function lerp(a: Point, b: Point, t: number): Point {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Just where a vertex is - what pens and patterns need. */
function position(p: Point): Point {
    return { x: p.x, y: p.y };
}

/** A handle worth keeping, rounded to the micron, or nothing. */
function handle(offset: Point | undefined): Point | undefined {
    if (!offset) return undefined;
    const rounded = roundPoint(offset);
    return Math.hypot(rounded.x, rounded.y) > NO_HANDLE ? rounded : undefined;
}

/**
 * A vertex as it is stored: handles only where there are any, the smooth flag
 * only when set - which keeps project files small.
 */
export function makeVertex(at: Point, handles: { handleIn?: Point; handleOut?: Point; smooth?: boolean } = {}): Vertex {
    const vertex: Vertex = { x: at.x, y: at.y };
    const handleIn = handle(handles.handleIn);
    const handleOut = handle(handles.handleOut);
    if (handleIn) vertex.handleIn = handleIn;
    if (handleOut) vertex.handleOut = handleOut;
    if (handles.smooth) vertex.smooth = true;
    return vertex;
}

/** Whether an anchor has a handle on either side. */
export function hasHandles(vertex: Vertex): boolean {
    return !!vertex.handleIn || !!vertex.handleOut;
}

/** Where a handle of an anchor points, in card mm. */
export function handlePoint(vertex: Vertex, side: HandleSide): Point | null {
    const offset = side === "in" ? vertex.handleIn : vertex.handleOut;
    return offset ? add(vertex, offset) : null;
}

/** The points a shape is edited by: an area's rings, or a line's points as its only ring. */
export function shapeRings(shape: Shape): Vertex[][] {
    return shape.kind === "area" ? shape.rings : [shape.points];
}

/** Whether the shape's rings join their last point back to their first. */
export function isClosed(shape: Shape): boolean {
    return shape.kind === "area" || shape.closed;
}

/**
 * Whether a line through these anchors can be a loop: three anchors, or two
 * with a curve between them to go round by.
 */
export function canLoop(points: Vertex[]): boolean {
    return points.length >= MIN_AREA_POINTS || (points.length === 2 && points.some(hasHandles));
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

/** One segment of a path as the cubic it is. */
export interface Segment {
    from: Point;
    c1: Point;
    c2: Point;
    to: Point;
    /** No handle on either side: a straight line. */
    straight: boolean;
}

function segmentCount(vertices: Vertex[], closed: boolean): number {
    if (vertices.length < 2) return 0;
    return closed ? vertices.length : vertices.length - 1;
}

/** Segment `i` of a ring: from vertex `i` to the next, the first again after the last. */
export function segmentAt(vertices: Vertex[], i: number): Segment {
    const from = vertices[i];
    const to = vertices[(i + 1) % vertices.length];
    return {
        from: position(from),
        c1: from.handleOut ? add(from, from.handleOut) : position(from),
        c2: to.handleIn ? add(to, to.handleIn) : position(to),
        to: position(to),
        straight: !from.handleOut && !to.handleIn,
    };
}

/** Every segment of a ring, in order. */
export function segments(vertices: Vertex[], closed: boolean): Segment[] {
    return Array.from({ length: segmentCount(vertices, closed) }, (_, i) => segmentAt(vertices, i));
}

/** Whether segment `i` bends: it does if either end has a handle on its side. */
export function isCurvedSpan(vertices: Vertex[], i: number): boolean {
    return !segmentAt(vertices, i).straight;
}

export function cubicAt(segment: Segment, t: number): Point {
    const { from: p0, c1, c2, to: p3 } = segment;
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

/**
 * How many equal steps of `t` keep a straight run within `FLATTEN_MM` of the
 * cubic - Wang's formula, from the largest second difference of its points.
 */
function stepsFor(segment: Segment): number {
    const { from: p0, c1, c2, to: p3 } = segment;
    const dd = Math.max(
        Math.hypot(p0.x - 2 * c1.x + c2.x, p0.y - 2 * c1.y + c2.y),
        Math.hypot(c1.x - 2 * c2.x + p3.x, c1.y - 2 * c2.y + p3.y)
    );
    const steps = Math.ceil(Math.sqrt((0.75 * dd) / FLATTEN_MM));
    return Math.min(MAX_STEPS_PER_SPAN, Math.max(1, steps));
}

/**
 * The path through a ring of vertices, segment by segment. Segment `i` runs
 * from vertex `i` to the next, as a polyline including both ends - just the
 * two ends when it is straight - at equal steps of the curve's parameter.
 */
export function pathSpans(vertices: Vertex[], closed: boolean): Point[][] {
    return segments(vertices, closed).map((segment) => {
        if (segment.straight) return [segment.from, segment.to];
        const steps = stepsFor(segment);
        const points = [segment.from];
        for (let s = 1; s < steps; s++) points.push(cubicAt(segment, s / steps));
        points.push(segment.to);
        return points;
    });
}

/**
 * The path through the vertices as one polyline - what the pen follows.
 *
 * It passes through every anchor exactly. A closed ring does not repeat its
 * first point at the end - rings close implicitly.
 */
export function curvePath(vertices: Vertex[], closed: boolean): Point[] {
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

/** SVG path data for a ring, curves and all - drawn exactly as it is. */
export function curveData(vertices: Vertex[], closed: boolean): string {
    if (vertices.length === 0) return "";
    const [first] = vertices;
    let d = `M${first.x} ${first.y}`;
    for (const segment of segments(vertices, closed)) {
        d += segment.straight
            ? `L${segment.to.x} ${segment.to.y}`
            : `C${segment.c1.x} ${segment.c1.y} ${segment.c2.x} ${segment.c2.y} ${segment.to.x} ${segment.to.y}`;
    }
    return closed ? `${d}Z` : d;
}

/** SVG path data for every ring of a shape. */
export function shapeData(shape: Shape): string {
    const closed = isClosed(shape);
    return shapeRings(shape).map((ring) => curveData(ring, closed)).join("");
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

/** How many of the shape's points are smooth, and how many points it has. */
export function curveCount(shape: Shape): { curves: number; points: number } {
    let curves = 0;
    let points = 0;
    for (const ring of shapeRings(shape)) {
        points += ring.length;
        for (const vertex of ring) if (vertex.smooth) curves++;
    }
    return { curves, points };
}

/**
 * The control point leaving `from` towards `to` on a centripetal Catmull-Rom
 * curve through `beyond`, `from` and `to`, in Bezier form (Yuksel et al.) -
 * so the curve runs through `from` without a kink, and does not overshoot or
 * loop at tight turns. With no `beyond`, a third of the way to `to`.
 */
function catmullRomControl(from: Point, to: Point, beyond: Point | null): Point {
    const straight = lerp(from, to, 1 / 3);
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

/** The anchors either side of vertex `i` along a ring - none past the ends of an open one. */
function neighbours(vertices: Vertex[], closed: boolean, i: number): { before: Vertex | null; after: Vertex | null } {
    const n = vertices.length;
    return {
        before: i > 0 ? vertices[i - 1] : closed && n > 1 ? vertices[n - 1] : null,
        after: i < n - 1 ? vertices[i + 1] : closed && n > 1 ? vertices[0] : null,
    };
}

/**
 * Handles for a vertex made smooth with none of its own: in line, along the
 * curve through its neighbours, as long as they are near - what pulling a
 * point smooth with a pen tool gives. At the end of an open path, just the
 * one handle, towards its neighbour.
 */
function autoHandles(vertices: Vertex[], closed: boolean, i: number): { handleIn?: Point; handleOut?: Point } {
    const v = vertices[i];
    const { before, after } = neighbours(vertices, closed, i);
    return {
        handleIn: before ? sub(catmullRomControl(v, before, after), v) : undefined,
        handleOut: after ? sub(catmullRomControl(v, after, before), v) : undefined,
    };
}

/** Handles turned to lie in line, each keeping its length: on the line between where they pointed. */
function alignHandles(handleIn: Point, handleOut: Point): { handleIn: Point; handleOut: Point } {
    const lengthIn = Math.hypot(handleIn.x, handleIn.y);
    const lengthOut = Math.hypot(handleOut.x, handleOut.y);
    const direction = { x: handleOut.x / lengthOut - handleIn.x / lengthIn, y: handleOut.y / lengthOut - handleIn.y / lengthIn };
    const size = Math.hypot(direction.x, direction.y);
    if (size < COINCIDENT) return { handleIn, handleOut };
    const unit = { x: direction.x / size, y: direction.y / size };
    return {
        handleIn: { x: -unit.x * lengthIn, y: -unit.y * lengthIn },
        handleOut: { x: unit.x * lengthOut, y: unit.y * lengthOut },
    };
}

/** A ring with some vertices made smooth or corners, as `pick` says - null leaves one as it is. */
function setSmoothWhere(vertices: Vertex[], closed: boolean, pick: (i: number) => boolean | null): Vertex[] {
    return vertices.map((v, i) => {
        const smooth = pick(i);
        if (smooth === null) return v;
        // A corner's handles go: the path turns sharply there.
        if (!smooth) return v.smooth || hasHandles(v) ? makeVertex(v) : v;
        if (v.smooth) return v;
        if (v.handleIn && v.handleOut) return makeVertex(v, { ...alignHandles(v.handleIn, v.handleOut), smooth: true });
        const auto = autoHandles(vertices, closed, i);
        return makeVertex(v, {
            handleIn: v.handleIn ?? auto.handleIn,
            handleOut: v.handleOut ?? auto.handleOut,
            smooth: true,
        });
    });
}

/** The shape with one point made smooth, or a corner. */
export function setVertexSmooth(shape: Shape, ref: VertexRef, smooth: boolean): Shape {
    const closed = isClosed(shape);
    return withRings(shape, shapeRings(shape).map((ring, r) =>
        r === ref.ring ? setSmoothWhere(ring, closed, (i) => (i === ref.index ? smooth : null)) : ring
    ));
}

/** The shape with every point made smooth, or every point a corner. */
export function setAllSmooth(shape: Shape, smooth: boolean): Shape {
    const closed = isClosed(shape);
    return withRings(shape, shapeRings(shape).map((ring) => setSmoothWhere(ring, closed, () => smooth)));
}

/**
 * A ring of the first project files - where curve points bent the path
 * through them as a Catmull-Rom curve - as anchors with the handles that draw
 * exactly the same curve.
 */
export function handlesFromCurvePoints(vertices: Vertex[], closed: boolean): Vertex[] {
    const n = vertices.length;
    const handles: { handleIn?: Point; handleOut?: Point }[] = vertices.map(() => ({}));
    for (let i = 0; i < segmentCount(vertices, closed); i++) {
        const j = (i + 1) % n;
        const from = vertices[i];
        const to = vertices[j];
        // The ends of an open path have nothing past them, so they act as corners.
        const before = from.smooth && (closed || i > 0) ? vertices[(i - 1 + n) % n] : null;
        const after = to.smooth && (closed || j < n - 1) ? vertices[(j + 1) % n] : null;
        if (!before && !after) continue;
        handles[i].handleOut = sub(catmullRomControl(from, to, before), from);
        handles[j].handleIn = sub(catmullRomControl(to, from, after), to);
    }
    return vertices.map((v, i) => makeVertex(v, { ...handles[i], smooth: v.smooth }));
}

/** Moves one point, its handles with it. */
export function moveVertex(shape: Shape, ref: VertexRef, to: Point): Shape {
    const rings = shapeRings(shape).map((ring, r) =>
        r === ref.ring ? ring.map((vertex, i) => (i === ref.index ? { ...vertex, x: to.x, y: to.y } : vertex)) : ring
    );
    return withRings(shape, rings);
}

function withHandle(vertex: Vertex, side: HandleSide, to: Point, independent: boolean): Vertex {
    const offset = sub(to, vertex);
    const other = side === "in" ? vertex.handleOut : vertex.handleIn;
    const smooth = !!vertex.smooth && !independent;
    let mirrored = other;
    const length = Math.hypot(offset.x, offset.y);
    if (smooth && other && length > NO_HANDLE) {
        const otherLength = Math.hypot(other.x, other.y);
        mirrored = { x: (-offset.x / length) * otherLength, y: (-offset.y / length) * otherLength };
    }
    return makeVertex(vertex, side === "in"
        ? { handleIn: offset, handleOut: mirrored, smooth }
        : { handleIn: mirrored, handleOut: offset, smooth });
}

/**
 * Moves one of a point's handles to point at `to`. On a smooth point the other
 * handle swings round to stay in line, keeping its length - unless
 * `independent`, which breaks them apart and makes the point a corner, as
 * Alt-dragging a handle does with a pen tool.
 */
export function moveHandle(shape: Shape, ref: VertexRef, side: HandleSide, to: Point, independent = false): Shape {
    const rings = shapeRings(shape).map((ring, r) =>
        r === ref.ring ? ring.map((vertex, i) => (i === ref.index ? withHandle(vertex, side, to, independent) : vertex)) : ring
    );
    return withRings(shape, rings);
}

/**
 * Pulls a point's handles out to `to`, the other in line opposite and just as
 * long - a smooth point, as dragging out a new point with a pen tool makes.
 * With `independent`, only the outgoing handle moves and the point is a corner.
 */
export function pullHandles(vertex: Vertex, to: Point, independent = false): Vertex {
    const offset = sub(to, vertex);
    if (independent) return makeVertex(vertex, { handleIn: vertex.handleIn, handleOut: offset });
    return makeVertex(vertex, { handleIn: { x: -offset.x, y: -offset.y }, handleOut: offset, smooth: true });
}

/** The shape with one point's handles pulled out to `to`; see `pullHandles`. */
export function pullVertexHandles(shape: Shape, ref: VertexRef, to: Point, independent = false): Shape {
    const rings = shapeRings(shape).map((ring, r) =>
        r === ref.ring ? ring.map((vertex, i) => (i === ref.index ? pullHandles(vertex, to, independent) : vertex)) : ring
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
 * Adds a point on segment `hit.index - 1` of ring `hit.ring`, `hit.t` of the
 * way along it, without changing the path's shape: a curve is split in two
 * there (de Casteljau), the new point smooth between its halves.
 */
export function splitSegment(shape: Shape, hit: { ring: number; index: number; t: number }): Shape {
    const rings = shapeRings(shape).map((ring, r) => {
        if (r !== hit.ring) return ring;
        const i = hit.index - 1;
        const j = (i + 1) % ring.length;
        const segment = segmentAt(ring, i);
        const t = Math.min(1, Math.max(0, hit.t));
        if (segment.straight) {
            return [...ring.slice(0, i + 1), makeVertex(roundPoint(lerp(segment.from, segment.to, t))), ...ring.slice(i + 1)];
        }
        const q0 = lerp(segment.from, segment.c1, t);
        const q1 = lerp(segment.c1, segment.c2, t);
        const q2 = lerp(segment.c2, segment.to, t);
        const r0 = lerp(q0, q1, t);
        const r1 = lerp(q1, q2, t);
        const at = roundPoint(lerp(r0, r1, t));
        const updated = ring.map((v, k) => {
            if (k === i) return makeVertex(v, { handleIn: v.handleIn, handleOut: sub(q0, v), smooth: v.smooth });
            if (k === j) return makeVertex(v, { handleIn: sub(q2, v), handleOut: v.handleOut, smooth: v.smooth });
            return v;
        });
        const added = makeVertex(at, { handleIn: sub(r0, at), handleOut: sub(r1, at), smooth: true });
        return [...updated.slice(0, i + 1), added, ...updated.slice(i + 1)];
    });
    return withRings(shape, rings);
}

/**
 * The shape without one of its points, or null when nothing worth keeping is
 * left.
 *
 * A hole too small to enclose anything goes altogether; a boundary or line too
 * small to draw takes the shape with it. A loop with nothing left to go round
 * by becomes an open line rather than a stroke that doubles back on itself.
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
    if (result.kind === "line" && result.closed && !canLoop(result.points)) {
        return { ...result, closed: false };
    }
    return result;
}

/** The shape moved by (dx, dy), rounded to the micron; handles go with their points. */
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

export function closestOnSegment(p: Point, a: Point, b: Point): { point: Point; distance: number; t: number } {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
    const point = { x: a.x + dx * t, y: a.y + dy * t };
    return { point, distance: distance(p, point), t };
}

export interface SegmentHit {
    ring: number;
    /** Where a point inserted on this segment would go. */
    index: number;
    /** How far along the segment, by its curve's parameter. */
    t: number;
    /** The nearest point on the path. */
    point: Point;
    distance: number;
    /** Whether the segment bends. */
    curved: boolean;
}

/**
 * The segment of a shape's path nearest `p`, for adding a point there.
 * Measured to the path as drawn, curves and all.
 */
export function nearestSegment(shape: Shape, p: Point): SegmentHit | null {
    const closed = isClosed(shape);
    const rings = shapeRings(shape);
    let best: SegmentHit | null = null;

    for (let r = 0; r < rings.length; r++) {
        const spans = pathSpans(rings[r], closed);
        for (let i = 0; i < spans.length; i++) {
            const span = spans[i];
            const steps = span.length - 1;
            for (let k = 0; k < steps; k++) {
                const hit = closestOnSegment(p, span[k], span[k + 1]);
                if (!best || hit.distance < best.distance) {
                    best = {
                        ring: r,
                        index: i + 1,
                        t: (k + hit.t) / steps,
                        point: hit.point,
                        distance: hit.distance,
                        curved: isCurvedSpan(rings[r], i),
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
