import {
    Clipper, Clipper64, ClipperOffset, ClipType, EndType, FillRule, JoinType, type Path64, type Paths64,
} from "@countertype/clipper2-ts";
import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../pdf/dxfGenerator";
import { CARD_POLYGON } from "./card";
import { curvePath, makeVertex, roundPoint, shapesInside } from "./geometry";
import type { AreaShape, Point, Shape, Vertex } from "./types";

/**
 * Regions of the card worked on as polygons, by Clipper2 (Angus Johnson's
 * polygon clipping and offsetting library, in a TypeScript port that follows
 * its releases): combining areas, taking the ones on top out of the ones
 * under them, shrinking a region by a set distance, and cutting pen lines to
 * fit inside one.
 *
 * Curves are flattened first (within a hundredth of a millimetre), and
 * Clipper2 works in whole numbers, so points are put on a micron grid.
 */

/** Clipper2 units to the millimetre. */
const SCALE = 1000;
/** How far round corners of a shrunk region may stray from true arcs, in Clipper2 units: 5 microns. */
const ARC_TOLERANCE = 5;
/** Overlaps smaller than this, in square mm, are just edges touching. */
const TOUCHING_MM2 = 1e-4;
/** Pieces of pen line shorter than this, in mm, are not worth drawing. */
const MIN_PIECE_MM = 0.05;

function toClipper(path: readonly Point[]): Path64 {
    return path.map((p) => ({ x: Math.round(p.x * SCALE), y: Math.round(p.y * SCALE) }));
}

function fromClipper(path: Path64): Point[] {
    return path.map((p) => ({ x: p.x / SCALE, y: p.y / SCALE }));
}

/**
 * The region closed polylines enclose, filled even-odd, as Clipper2 has it:
 * no overlaps, each outside going one way round and each hole the other.
 */
export function regionOf(rings: readonly (readonly Point[])[]): Paths64 {
    const paths = rings.filter((ring) => ring.length >= 3).map(toClipper);
    return paths.length === 0 ? [] : Clipper.union(paths, FillRule.EvenOdd);
}

/** A region's outlines, outsides and holes, to fill even-odd. */
export function regionRings(region: Paths64): Point[][] {
    return region.map(fromClipper);
}

/** The card as a region. */
const CARD_REGION = regionOf([CARD_POLYGON]);

/** The region an area covers: its rings, filled even-odd. */
export function areaRegion(area: AreaShape): Paths64 {
    return regionOf(area.rings.map((ring) => curvePath(ring, true)));
}

/**
 * The part of `area` its pattern fills: what of it is on the card and not
 * under any of `above`, the areas on top of it. Each area keeps to its own
 * part of the card - where two overlap, the one on top has the overlap.
 */
export function visibleRegion(area: AreaShape, above: readonly AreaShape[]): Paths64 {
    const own = areaRegion(area);
    if (own.length === 0) return [];
    const onCard = Clipper.intersect(own, CARD_REGION, FillRule.NonZero);
    // Each area's region is one deep everywhere it covers, so summed by
    // non-zero winding they make up everything any of them covers.
    const covering = above.flatMap(areaRegion);
    if (onCard.length === 0 || covering.length === 0) return onCard;
    return Clipper.difference(onCard, covering, FillRule.NonZero);
}

/** Whether two regions overlap - rather than only touching, or being apart. */
function overlap(a: Paths64, b: Paths64): boolean {
    if (a.length === 0 || b.length === 0) return false;
    const shared = Clipper.intersect(a, b, FillRule.NonZero);
    return Math.abs(Clipper.areaPaths(shared)) / (SCALE * SCALE) > TOUCHING_MM2;
}

/** Whether any two of the areas overlap - rather than only touching, or being apart. */
export function anyOverlap(areas: AreaShape[]): boolean {
    const regions = areas.map(areaRegion);
    for (let i = 0; i < regions.length; i++) {
        for (let j = i + 1; j < regions.length; j++) {
            if (overlap(regions[i], regions[j])) return true;
        }
    }
    return false;
}

/** Whether the area overlaps what `rings` enclose, filled even-odd. */
export function overlapsRings(area: AreaShape, rings: Vertex[][]): boolean {
    return overlap(areaRegion(area), regionOf(rings.map((ring) => curvePath(ring, true))));
}

/**
 * The shapes a box between `a` and `b` takes in: every area it reaches into -
 * areas are often too big to box whole - and lines wholly inside it, so a box
 * round stray strokes takes just them.
 */
export function shapesInBox(shapes: Shape[], a: Point, b: Point): string[] {
    const lines = new Set(shapesInside(shapes.filter((shape) => shape.kind === "line"), a, b));
    const box = regionOf([[a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]]);
    return shapes
        .filter((shape) => (shape.kind === "area" ? overlap(areaRegion(shape), box) : lines.has(shape.id)))
        .map((shape) => shape.id);
}

/** A box on the card, by two opposite corners, added to a region or taken away. */
export interface RegionBox {
    a: Point;
    b: Point;
    subtract: boolean;
}

/**
 * The region `boxes` make, in turn - each added, or taken away - as rings of
 * corners: each piece's outside and its holes, to fill even-odd.
 */
export function boxRings(boxes: readonly RegionBox[]): Vertex[][] {
    let region: Paths64 = [];
    for (const { a, b, subtract } of boxes) {
        if (Math.abs(b.x - a.x) * Math.abs(b.y - a.y) < TOUCHING_MM2) continue;
        // Always the same way round, whichever way it was dragged: under the
        // non-zero rule a box going the other way would cancel the overlap.
        const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
        const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
        const corners = toClipper([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
        region = subtract
            ? Clipper.difference(region, [corners], FillRule.NonZero)
            : Clipper.union([...region, corners], FillRule.NonZero);
    }
    return region.map((path) => fromClipper(path).map((p) => makeVertex(roundPoint(p))));
}

/**
 * The outline of everything the areas cover between them, as rings of
 * corners - each region's outside and its holes, to fill even-odd.
 */
export function unionRings(areas: AreaShape[]): Vertex[][] {
    const merged = Clipper.union(areas.flatMap(areaRegion), FillRule.NonZero);
    return merged.map((path) => fromClipper(path).map((p) => makeVertex(roundPoint(p))));
}

/**
 * The region `rings` enclose (even-odd) shrunk by `by` mm all round, holes
 * growing to match - its outlines, with corners rounded as an offset rounds
 * them. Nothing once it has shrunk away.
 */
export function insetRings(rings: Point[][], by: number): Point[][] {
    return insetRegion(regionOf(rings), by);
}

/** `insetRings` for a region already worked out by `regionOf`. */
export function insetRegion(region: Paths64, by: number): Point[][] {
    return inset(region, by * SCALE).map(fromClipper);
}

/** The region shrunk by `by` Clipper2 units, as a region. */
function inset(region: Paths64, by: number): Paths64 {
    if (region.length === 0) return [];
    const offset = new ClipperOffset(2, ARC_TOLERANCE);
    offset.addPaths(region, JoinType.Round, EndType.Polygon);
    const solution: Paths64 = [];
    offset.execute(-by, solution);
    return solution;
}

/** Further past the card than anything is measured from - its diagonal is about 110 mm. */
const AROUND_MM = 250;

/**
 * Everything round the card, out to `AROUND_MM`. It reaches two microns onto
 * the card, so a region along the card's edge meets it without a seam.
 */
const AROUND_CARD: Paths64 = (() => {
    const far = toClipper([
        { x: -AROUND_MM, y: -AROUND_MM },
        { x: AROUND_MM, y: -AROUND_MM },
        { x: AROUND_MM, y: AROUND_MM },
        { x: -AROUND_MM, y: AROUND_MM },
    ]);
    return Clipper.difference([far], inset(CARD_REGION, 2), FillRule.NonZero);
})();

/**
 * The region with the card's edge taken away from round it, as if the
 * region carried on past the card - so that measuring in from its edges
 * measures from the area's own edges, and the edges of areas on top, but not
 * from the card's. Nothing, where the region's edge is all the card's.
 */
export function withoutCardEdge(region: Paths64): Paths64 {
    if (region.length === 0) return [];
    const opened = Clipper.union([...region, ...AROUND_CARD], FillRule.NonZero);
    // Just the far outside left: the region was the whole card.
    return opened.length > 1 ? opened : [];
}

function pathLength(path: Point[]): number {
    let length = 0;
    for (let i = 0; i + 1 < path.length; i++) length += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
    return length;
}

/** Grid cells, in mm: about the size of a pattern's detail. */
const CELL_MM = 1;
/** Points of a path looked at together: few enough that they rarely reach from deep inside to the edge. */
const CHUNK_POINTS = 12;

const OUTSIDE = 0;
const INSIDE = 1;
const EDGE = 2;

/**
 * A region as a grid of cells, each wholly inside it, wholly outside, or
 * near its edge - so the parts of pen lines well inside or well outside can
 * be kept or dropped at once, and only those near the edge need clipping.
 */
interface CellGrid {
    /** Whether the points `from` to `to` of `path` are all inside, all outside, or near the edge. */
    classify: (path: Point[], from: number, to: number) => number;
}

function cellGrid(region: Paths64): CellGrid {
    const rings = region.map(fromClipper);
    const box = Clipper.getBoundsPaths(region);
    const x0 = box.left / SCALE - CELL_MM;
    const y0 = box.top / SCALE - CELL_MM;
    const columns = Math.ceil((box.right / SCALE + CELL_MM - x0) / CELL_MM) + 1;
    const rows = Math.ceil((box.bottom / SCALE + CELL_MM - y0) / CELL_MM) + 1;
    const cells = new Uint8Array(columns * rows);

    // Every cell an edge passes through is near the edge, and so are the
    // cells round it, so that a cell not marked has no edge anywhere in it.
    const mark = (x: number, y: number) => {
        const column = Math.floor((x - x0) / CELL_MM);
        const row = Math.floor((y - y0) / CELL_MM);
        for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++) {
            for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c++) cells[r * columns + c] = EDGE;
        }
    };
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (CELL_MM / 4)) + 1;
            for (let k = 0; k <= steps; k++) mark(a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
        }
    }

    // The rest are each wholly in or out: whichever their middle is, by
    // counting edge crossings along their row (even-odd).
    for (let row = 0; row < rows; row++) {
        const y = y0 + (row + 0.5) * CELL_MM;
        const crossings: number[] = [];
        for (const ring of rings) {
            for (let i = 0; i < ring.length; i++) {
                const a = ring[i];
                const b = ring[(i + 1) % ring.length];
                if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
                    crossings.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
                }
            }
        }
        crossings.sort((m, n) => m - n);
        let passed = 0;
        for (let column = 0; column < columns; column++) {
            const x = x0 + (column + 0.5) * CELL_MM;
            while (passed < crossings.length && crossings[passed] < x) passed++;
            const at = row * columns + column;
            if (cells[at] !== EDGE) cells[at] = passed % 2 === 1 ? INSIDE : OUTSIDE;
        }
    }

    return {
        classify: (path, from, to) => {
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            for (let i = from; i <= to; i++) {
                const p = path[i];
                if (p.x < minX) minX = p.x;
                if (p.x > maxX) maxX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.y > maxY) maxY = p.y;
            }
            const c0 = Math.floor((minX - x0) / CELL_MM);
            const c1 = Math.floor((maxX - x0) / CELL_MM);
            const r0 = Math.floor((minY - y0) / CELL_MM);
            const r1 = Math.floor((maxY - y0) / CELL_MM);
            // Off the grid altogether is outside; partly off, past the
            // outermost cells, which are outside too.
            if (c1 < 0 || r1 < 0 || c0 >= columns || r0 >= rows) return OUTSIDE;
            let seen = -1;
            for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) {
                for (let c = Math.max(0, c0); c <= Math.min(columns - 1, c1); c++) {
                    const state = cells[r * columns + c];
                    if (state === EDGE || (seen !== -1 && state !== seen)) return EDGE;
                    seen = state;
                }
            }
            if ((c0 < 0 || r0 < 0 || c1 >= columns || r1 >= rows) && seen === INSIDE) return EDGE;
            return seen === -1 ? OUTSIDE : seen;
        },
    };
}

/** A point on Clipper2's micron grid, as clipped pieces' ends are, so pieces can be joined back up where they meet. */
function onGrid(p: Point): Point {
    return { x: Math.round(p.x * SCALE) / SCALE, y: Math.round(p.y * SCALE) / SCALE };
}

/**
 * Pieces joined end to end where exactly two of them meet - where a path
 * was split to clip part of it - so the pen does not lift there. Where three
 * or more meet, they are left as they are.
 */
function joinPieces(pieces: Point[][]): Point[][] {
    const key = (p: Point) => `${Math.round(p.x * SCALE)},${Math.round(p.y * SCALE)}`;
    const ends = new Map<string, number[]>();
    pieces.forEach((piece, i) => {
        for (const p of [piece[0], piece[piece.length - 1]]) {
            const k = key(p);
            const list = ends.get(k);
            if (list) list.push(i);
            else ends.set(k, [i]);
        }
    });
    const used = new Uint8Array(pieces.length);
    /** The one other piece ending at `k`, if exactly two pieces end there and it is not joined yet. */
    const partner = (k: string): number | null => {
        const list = ends.get(k);
        if (!list || list.length !== 2) return null;
        const free = list.filter((i) => used[i] === 0);
        return free.length === 1 ? free[0] : null;
    };

    const joined: Point[][] = [];
    for (let i = 0; i < pieces.length; i++) {
        if (used[i]) continue;
        used[i] = 1;
        let path = pieces[i];
        // Onwards from its end, then back from its start.
        for (const forwards of [true, false]) {
            for (;;) {
                const k = key(forwards ? path[path.length - 1] : path[0]);
                const next = partner(k);
                if (next === null) break;
                used[next] = 1;
                const piece = pieces[next];
                const startsHere = key(piece[0]) === k;
                if (forwards) path = [...path, ...(startsHere ? piece : [...piece].reverse()).slice(1)];
                else path = [...(startsHere ? [...piece].reverse() : piece).slice(0, -1), ...path];
            }
        }
        joined.push(path);
    }
    return joined;
}

/**
 * The parts of the open `paths` inside `region` - for patterns drawn across
 * the whole card and then cut to an area's shape, holes and all.
 *
 * Clipped by Clipper2, but only where they come near the region's edge: a
 * grid of the region keeps the stretches well inside as they are and drops
 * those well outside, which is most of a pattern, and far quicker. Scraps too
 * short to draw are left out.
 */
export function clipToRegion(paths: readonly Point[][], region: Paths64): Point[][] {
    if (region.length === 0) return [];
    const grid = cellGrid(region);
    const kept: Point[][] = [];
    const near: Paths64 = [];

    for (const path of paths) {
        if (path.length < 2) continue;
        let run: Point[] | null = null;
        for (let from = 0; from < path.length - 1; from += CHUNK_POINTS) {
            const to = Math.min(path.length - 1, from + CHUNK_POINTS);
            const state = grid.classify(path, from, to);
            if (state === INSIDE) {
                if (run) {
                    for (let i = from + 1; i <= to; i++) run.push(path[i]);
                } else {
                    run = path.slice(from, to + 1);
                    run[0] = onGrid(run[0]);
                }
                continue;
            }
            if (run) {
                run[run.length - 1] = onGrid(run[run.length - 1]);
                kept.push(run);
                run = null;
            }
            if (state === EDGE) near.push(toClipper(path.slice(from, to + 1)));
        }
        if (run) {
            run[run.length - 1] = onGrid(run[run.length - 1]);
            kept.push(run);
        }
    }

    const clipped: Point[][] = [];
    if (near.length > 0) {
        const clipper = new Clipper64();
        clipper.addOpenSubject(near);
        clipper.addClip(region);
        const closed: Paths64 = [];
        const inside: Paths64 = [];
        clipper.execute(ClipType.Intersection, FillRule.NonZero, closed, inside);
        for (const path of inside) clipped.push(fromClipper(path));
    }
    return joinPieces([...kept, ...clipped]).filter((path) => pathLength(path) >= MIN_PIECE_MM);
}

/**
 * How far past the card's edge a point may be and still count as on it, in
 * mm: enough for the edge itself - the card's own outline, as a background's
 * is - to stay whole, with its corners' curves a hair outside true circles.
 */
const ON_CARD_SLACK_MM = 0.01;

/** The card, grown by the slack: what a pen path is cut to. */
const ON_CARD_REGION: Paths64 = inset(CARD_REGION, -ON_CARD_SLACK_MM * SCALE);

/** Whether a point is on the card, round its rounded corners. */
function isOnCard(p: Point): boolean {
    const { width, height } = CARD_DIMENSIONS;
    const r = MTG_CORNER_RADIUS;
    const nearest = { x: Math.min(Math.max(p.x, r), width - r), y: Math.min(Math.max(p.y, r), height - r) };
    return Math.hypot(p.x - nearest.x, p.y - nearest.y) <= r + ON_CARD_SLACK_MM;
}

/** A pen path, and whether it joins its last point back to its first. */
export interface PenPath {
    points: Point[];
    closed: boolean;
}

/**
 * What of a pen path is on the card: all of it, as it was, if it never leaves
 * - the card is convex, so a path whose points are all on it is - or else the
 * pieces of it on the card, open where it was cut.
 */
export function keepOnCard(points: Point[], closed: boolean): PenPath[] {
    if (points.every(isOnCard)) return [{ points, closed }];
    const path = closed ? [...points, points[0]] : points;
    return clipToRegion([path], ON_CARD_REGION).map((piece) => ({ points: piece, closed: false }));
}
