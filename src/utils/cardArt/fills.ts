import { CARD_DIMENSIONS } from "../../types/card";
import { CARD_POLYGON } from "./card";
import { pointInRings } from "./geometry";
import { clipToRegion, insetRegion, regionOf, withoutCardEdge } from "./regions";
import type { Point } from "./types";

/**
 * Fill patterns beyond straight lines.
 *
 * Most are sheets: drawn once across the whole card for a set of settings,
 * kept, and cut to each area's shape. So an area's pattern does not change as
 * the area is edited - only where it is cut - and two areas with the same
 * settings line up where they meet. Outline echoes are the exception, since
 * they follow the area's own edge.
 *
 * Sizes are in mm, angles in degrees anticlockwise as seen on the card.
 * Patterns with chance in them are driven by a seeded generator, so a sheet
 * draws the same every time.
 */

/** Teeth on a large gear, unless set. */
export const GEAR_TEETH = 12;
/** How far a gear tooth's sides lean in, unless set: blunt rather than pointed. */
export const GEAR_FLANK_DEGREES = 10;

/** Guard against a setting that would draw an unbounded number of things. */
export const MAX_ITEMS = 200000;
/** How many sheets are kept, so going back to recent settings is instant. */
const SHEETS_KEPT = 12;

const sheets = new Map<string, Point[][]>();

/** The sheet for `key`, made by `make` if it is not kept already. */
export function sheet(key: string, make: () => Point[][]): Point[][] {
    const kept = sheets.get(key);
    if (kept) {
        // Most recently used last, so the oldest is first to go.
        sheets.delete(key);
        sheets.set(key, kept);
        return kept;
    }
    const made = make();
    sheets.set(key, made);
    if (sheets.size > SHEETS_KEPT) sheets.delete(sheets.keys().next().value!);
    return made;
}

/** A point turned by an angle about the card's origin, into a pattern's own frame and back. */
export interface Frame {
    toLocal: (p: Point) => Point;
    toCard: (p: Point) => Point;
}

/** Cosine and sine, exact at multiples of 90° so grids at right angles stay exactly square. */
function cosSin(angleDegrees: number): [number, number] {
    const quarter = angleDegrees / 90;
    if (Number.isInteger(quarter)) {
        const turns = ((quarter % 4) + 4) % 4;
        return ([[1, 0], [0, 1], [-1, 0], [0, -1]] as [number, number][])[turns];
    }
    const radians = (angleDegrees * Math.PI) / 180;
    return [Math.cos(radians), Math.sin(radians)];
}

export function frame(angleDegrees: number): Frame {
    // Card y runs down, so "anticlockwise as seen" is a clockwise turn here.
    const [cos, sin] = cosSin(angleDegrees);
    return {
        toLocal: (p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }),
        toCard: (p) => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos }),
    };
}

export interface Bounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

function bounds(points: Point[]): Bounds {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of points) {
        b.minX = Math.min(b.minX, p.x);
        b.minY = Math.min(b.minY, p.y);
        b.maxX = Math.max(b.maxX, p.x);
        b.maxY = Math.max(b.maxY, p.y);
    }
    return b;
}

const CARD_CORNERS: Point[] = [
    { x: 0, y: 0 },
    { x: CARD_DIMENSIONS.width, y: 0 },
    { x: CARD_DIMENSIONS.width, y: CARD_DIMENSIONS.height },
    { x: 0, y: CARD_DIMENSIONS.height },
];

/** The card's extent in a pattern's own frame - all a sheet has to cover. */
export function cardBounds(f: Frame): Bounds {
    return bounds(CARD_CORNERS.map(f.toLocal));
}

/** A small, fast seeded generator (mulberry32): the same seed gives the same numbers. */
export function random(seed: number): () => number {
    let state = (Math.floor(seed) * 0x9e3779b9) >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A closed polygon round a circle, as a path that ends where it starts. */
function circle(centre: Point, radius: number, sides = 16): Point[] {
    return Array.from({ length: sides + 1 }, (_, i) => {
        const angle = (2 * Math.PI * i) / sides;
        return { x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) };
    });
}

function close(path: Point[]): Point[] {
    return path.length > 0 ? [...path, path[0]] : path;
}

/** Distance from `p` to the line through `a` and `b` (or to `a`, if they are the same point). */
function offLine(p: Point, a: Point, b: Point): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / length;
}

/** A polyline with the points it does not need dropped, keeping within `tolerance` mm of it (Ramer-Douglas-Peucker). */
export function simplify(path: Point[], tolerance: number): Point[] {
    if (path.length < 3) return path;
    const keep = new Uint8Array(path.length);
    keep[0] = 1;
    keep[path.length - 1] = 1;
    const stack: [number, number][] = [[0, path.length - 1]];
    while (stack.length > 0) {
        const [first, last] = stack.pop()!;
        let worst = -1;
        let at = -1;
        for (let i = first + 1; i < last; i++) {
            const d = offLine(path[i], path[first], path[last]);
            if (d > worst) {
                worst = d;
                at = i;
            }
        }
        if (at >= 0 && worst > tolerance) {
            keep[at] = 1;
            stack.push([first, at], [at, last]);
        }
    }
    return path.filter((_, i) => keep[i] === 1);
}

/**
 * A honeycomb across the card, hexagons `size` across their flats pointing
 * up the pattern's frame. Drawn as a zigzag along each row's top, shared with
 * the row above, and the upright sides between - so no edge is drawn twice.
 */
function honeycombSheet(size: number, angleDegrees: number): Point[][] {
    return sheet(`honeycomb:${size}:${angleDegrees}`, () => {
        const f = frame(angleDegrees);
        const b = cardBounds(f);
        const w = size;
        const s = size / Math.sqrt(3);
        const v = 1.5 * s;
        const firstRow = Math.floor(b.minY / v) - 1;
        const lastRow = Math.ceil(b.maxY / v) + 1;
        const firstColumn = Math.floor(b.minX / w) - 1;
        const lastColumn = Math.ceil(b.maxX / w) + 1;
        if ((lastRow - firstRow) * (lastColumn - firstColumn) > MAX_ITEMS) return [];

        const paths: Point[][] = [];
        for (let row = firstRow; row <= lastRow; row++) {
            const cy = row * v;
            const shift = row % 2 === 0 ? 0 : w / 2;
            // The row's top edge: up to each hexagon's point, down to its shoulders.
            const zigzag: Point[] = [];
            for (let j = 2 * firstColumn; j <= 2 * lastColumn; j++) {
                const x = (j * w) / 2 + shift;
                zigzag.push({ x, y: j % 2 === 0 ? cy - s : cy - s / 2 });
            }
            paths.push(zigzag);
            for (let column = firstColumn; column <= lastColumn; column++) {
                const x = column * w + shift - w / 2;
                paths.push([{ x, y: cy - s / 2 }, { x, y: cy + s / 2 }]);
            }
        }
        return paths.map((path) => path.map(f.toCard));
    });
}

export function honeycomb(rings: Point[][], size: number, angleDegrees: number): Point[][] {
    if (!(size > 0)) return [];
    return clipToRegion(honeycombSheet(size, angleDegrees), regionOf(rings));
}

/**
 * One gear's outline: `teeth` teeth round a pitch circle of `pitchRadius`,
 * the first pointing along `phase`. Shaped as a gear rack's are - straight
 * flanks leaning in at `flankDegrees` (the pressure angle: 0° makes square
 * teeth, more makes them taper to a point), measured along the circle rather
 * than by angle - each tooth `play` modules thinner than it would be to fill
 * its gap, so that meshing gears' outlines do not touch.
 */
function gearOutline(
    centre: Point,
    pitchRadius: number,
    teeth: number,
    phase: number,
    flankDegrees: number,
    play: number,
): Point[] {
    const module = (2 * pitchRadius) / teeth;
    const addendum = 0.9 * module;
    const dedendum = 1.15 * module;
    const pitch = (2 * Math.PI) / teeth;
    const flank = Math.tan((flankDegrees * Math.PI) / 180);
    // Half a tooth's thickness at the pitch circle.
    const thickness = (Math.PI * module) / 4 - (play * module) / 2;
    /** Half a tooth's width, as an angle, `h` out from the pitch circle. */
    const halfAngle = (h: number) =>
        Math.min(0.49 * pitch, Math.max(0.02 * pitch, (thickness - h * flank) / (pitchRadius + h)));
    const at = (radius: number, angle: number): Point => ({
        x: centre.x + radius * Math.cos(angle),
        y: centre.y + radius * Math.sin(angle),
    });
    const root = pitchRadius - dedendum;
    const tip = pitchRadius + addendum;
    const points: Point[] = [];
    for (let k = 0; k < teeth; k++) {
        const middle = phase + k * pitch;
        points.push(
            at(root, middle - pitch / 2),
            at(root, middle - halfAngle(-dedendum)),
            at(tip, middle - halfAngle(addendum)),
            at(tip, middle + halfAngle(addendum)),
            at(root, middle + halfAngle(-dedendum)),
        );
    }
    return close(points);
}

/** Whether two polylines cross or touch. */
function polylinesCross(a: Point[], b: Point[]): boolean {
    for (let i = 0; i + 1 < a.length; i++) {
        const p = a[i];
        const rx = a[i + 1].x - p.x;
        const ry = a[i + 1].y - p.y;
        for (let j = 0; j + 1 < b.length; j++) {
            const q = b[j];
            const sx = b[j + 1].x - q.x;
            const sy = b[j + 1].y - q.y;
            const den = rx * sy - ry * sx;
            if (Math.abs(den) < 1e-12) continue;
            const t = ((q.x - p.x) * sy - (q.y - p.y) * sx) / den;
            const u = ((q.x - p.x) * ry - (q.y - p.y) * rx) / den;
            if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
        }
    }
    return false;
}

/** How close two polylines that do not cross come, measured from each one's points to the other. */
function closestApproach(a: Point[], b: Point[]): number {
    let best = Infinity;
    for (const [from, to] of [[a, b], [b, a]]) {
        for (const p of from) {
            for (let j = 0; j + 1 < to.length; j++) {
                const q = to[j];
                const dx = to[j + 1].x - q.x;
                const dy = to[j + 1].y - q.y;
                const t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / (dx * dx + dy * dy || 1)));
                best = Math.min(best, Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy));
            }
        }
    }
    return best;
}

/** The gap left between meshing gears' outlines, in modules: clear at pen width at the sizes on offer. */
const MESH_CLEARANCE = 0.12;
const plays = new Map<string, number>();

/**
 * The least play, in modules, that keeps a large gear and a small one
 * meshing with it `MESH_CLEARANCE` apart - so teeth are as full as they can
 * be. Gears with few teeth need more: their gaps narrow towards the middle
 * faster than a straight rack's would. Found by bisection on one meshing
 * pair, which stands for them all, since each meshes with its four
 * neighbours alike.
 */
function meshPlay(largeTeeth: number, smallTeeth: number, flankDegrees: number): number {
    const key = `${largeTeeth}:${smallTeeth}:${flankDegrees}`;
    const kept = plays.get(key);
    if (kept !== undefined) return kept;
    const large = largeTeeth / 2;
    const small = smallTeeth / 2;
    const clear = (play: number) => {
        const a = gearOutline({ x: 0, y: 0 }, large, largeTeeth, 0, flankDegrees, play);
        const b = gearOutline({ x: large + small, y: 0 }, small, smallTeeth, Math.PI / smallTeeth, flankDegrees, play);
        return !polylinesCross(a, b) && closestApproach(a, b) >= MESH_CLEARANCE;
    };
    let low = 0.2;
    let high = 1.2;
    if (!clear(low)) {
        for (let i = 0; i < 12; i++) {
            const middle = (low + high) / 2;
            if (clear(middle)) high = middle;
            else low = middle;
        }
        low = high;
    }
    plays.set(key, low);
    return low;
}

/**
 * Teeth on the large gears and the small ones. Both are multiples of four,
 * so every gear meshes with all four neighbours - a tooth of the large gear
 * pointing at each, a gap of the small one - and the small ones have about
 * three quarters as many.
 */
function teethCounts(teeth: number): [number, number] {
    const large = Math.max(12, Math.round(teeth / 4) * 4);
    return [large, Math.max(8, Math.round((0.75 * large) / 4) * 4)];
}

/**
 * Gears of two sizes in a checkerboard across the card, each meshing with
 * the four round it: the large ones `size` across their teeth with `teeth`
 * of them, the small ones smaller. A large gear has a tooth pointing at each
 * neighbour, a small one a gap - turned half a tooth - so they interlock.
 * Each has a hub drawn in it.
 */
function gearSheet(size: number, teeth: number, flankDegrees: number, angleDegrees: number): Point[][] {
    const [largeTeeth, smallTeeth] = teethCounts(teeth);
    return sheet(`gears:${size}:${largeTeeth}:${flankDegrees}:${angleDegrees}`, () => {
        const f = frame(angleDegrees);
        const b = cardBounds(f);
        const module = size / (largeTeeth + 1.8);
        const big = (module * largeTeeth) / 2;
        const small = (module * smallTeeth) / 2;
        const gap = big + small;
        const first = { x: Math.floor(b.minX / gap) - 1, y: Math.floor(b.minY / gap) - 1 };
        const last = { x: Math.ceil(b.maxX / gap) + 1, y: Math.ceil(b.maxY / gap) + 1 };
        if ((last.x - first.x) * (last.y - first.y) > MAX_ITEMS / 100) return [];

        const play = meshPlay(largeTeeth, smallTeeth, flankDegrees);
        const paths: Point[][] = [];
        for (let i = first.x; i <= last.x; i++) {
            for (let j = first.y; j <= last.y; j++) {
                const centre = { x: i * gap, y: j * gap };
                const large = (i + j) % 2 === 0;
                const outline = large
                    ? gearOutline(centre, big, largeTeeth, 0, flankDegrees, play)
                    : gearOutline(centre, small, smallTeeth, Math.PI / smallTeeth, flankDegrees, play);
                paths.push(outline, circle(centre, 0.3 * (large ? big : small), 20));
            }
        }
        return paths.map((path) => path.map(f.toCard));
    });
}

export function gears(
    rings: Point[][],
    size: number,
    angleDegrees: number,
    teeth = GEAR_TEETH,
    flankDegrees = GEAR_FLANK_DEGREES,
): Point[][] {
    if (!(size > 0)) return [];
    return clipToRegion(gearSheet(size, teeth, flankDegrees, angleDegrees), regionOf(rings));
}

/**
 * Lines following the area's edges, `spacing` apart, rippling out from them
 * across the area until they meet - from its own edges, its holes and the
 * areas on top of it, but not the card's edge, which they run into and stop
 * at. An area whose only edge is the card's echoes that instead, inwards.
 * Corners round off as the lines move away, as an offset rounds them.
 */
export function echoes(rings: Point[][], spacing: number): Point[][] {
    if (!(spacing > 0)) return [];
    const region = regionOf(rings);
    if (region.length === 0) return [];
    const opened = withoutCardEdge(region);
    const from = opened.length > 0 ? opened : region;
    const paths: Point[][] = [];
    for (let k = 1; paths.length < MAX_ITEMS; k++) {
        const ring = insetRegion(from, k * spacing).map(close);
        // Beyond the card, the opened-out region's echoes are nothing to draw.
        const inside = from === region ? ring : clipToRegion(ring, region);
        if (inside.length === 0) break;
        paths.push(...inside);
    }
    return paths;
}

/** A whirlpool in the swirls' flow: where it is, how wide, and which way it turns. */
interface Vortex {
    x: number;
    y: number;
    radius: number;
    turn: number;
}

/**
 * Flowing lines curling round whirlpools across the card, like the sky in
 * Starry Night: streamlines of a flow along `angleDegrees` stirred by
 * vortices about `swirlSize` across, each drawing in a little so the lines
 * spiral.
 *
 * The lines are spread evenly `spacing` apart by Jobard and Lefer's method
 * ("Creating Evenly-Spaced Streamlines of Arbitrary Density", 1997): each is
 * traced from a seed until it comes within half a spacing of another line,
 * and new seeds are tried a spacing out to either side of the lines so far.
 * `seed` places the whirlpools.
 */
function swirlSheet(spacing: number, swirlSize: number, angleDegrees: number, seed: number): Point[][] {
    return sheet(`swirls:${spacing}:${swirlSize}:${angleDegrees}:${seed}`, () => {
        const margin = spacing;
        const b = {
            minX: -margin,
            minY: -margin,
            maxX: CARD_DIMENSIONS.width + margin,
            maxY: CARD_DIMENSIONS.height + margin,
        };
        const rand = random(seed);
        const [cos, sin] = cosSin(angleDegrees);
        // As seen on the card, y running down.
        const drift = { x: cos, y: -sin };

        // One whirlpool somewhere in each cell, two swirls across, so they
        // do not crowd. A vortex reaches less than a cell, so a point only
        // feels those in its own cell and the eight round it.
        const cell = 2 * swirlSize;
        const vx0 = b.minX - cell;
        const vy0 = b.minY - cell;
        const vColumns = Math.ceil((b.maxX - vx0) / cell) + 2;
        const vRows = Math.ceil((b.maxY - vy0) / cell) + 2;
        const vortices: Vortex[] = [];
        for (let row = 0; row < vRows; row++) {
            for (let column = 0; column < vColumns; column++) {
                vortices.push({
                    x: vx0 + (column + rand()) * cell,
                    y: vy0 + (row + rand()) * cell,
                    radius: (0.35 + 0.3 * rand()) * swirlSize,
                    turn: rand() < 0.75 ? 1 : -1,
                });
            }
        }

        /** Which way the flow runs at (x, y): the drift, plus each vortex's turning (a Lamb-Oseen vortex) and its draw inwards. */
        const flow = (x: number, y: number, out: Point): boolean => {
            let fx = drift.x;
            let fy = drift.y;
            const column = Math.floor((x - vx0) / cell);
            const row = Math.floor((y - vy0) / cell);
            for (let r = row - 1; r <= row + 1; r++) {
                if (r < 0 || r >= vRows) continue;
                for (let c = column - 1; c <= column + 1; c++) {
                    if (c < 0 || c >= vColumns) continue;
                    const vortex = vortices[r * vColumns + c];
                    const dx = x - vortex.x;
                    const dy = y - vortex.y;
                    const r2 = dx * dx + dy * dy;
                    const reach = 9 * vortex.radius * vortex.radius;
                    if (r2 >= reach || r2 < 1e-12) continue;
                    const d = Math.sqrt(r2);
                    // Strongest a little out from the middle, three times the
                    // drift there, and fading smoothly to nothing three radii
                    // out - a sudden edge would kink the lines crossing it.
                    const fade = (1 - r2 / reach) ** 2;
                    const speed = (fade * 3.5 * vortex.radius * (1 - Math.exp(-r2 / (vortex.radius * vortex.radius)))) / d;
                    fx += speed * (-dy / d) * vortex.turn - 0.18 * speed * (dx / d);
                    fy += speed * (dx / d) * vortex.turn - 0.18 * speed * (dy / d);
                }
            }
            const size = Math.hypot(fx, fy);
            if (size < 1e-9) return false;
            out.x = fx / size;
            out.y = fy / size;
            return true;
        };

        const separation = spacing;
        const tooClose = 0.5 * spacing;
        const step = Math.min(0.2, spacing / 4);
        // A line's own points nearer than this along it are always near it, and do not count.
        const ownReach = 2 * separation;
        const outside = (x: number, y: number) => x < b.minX || x > b.maxX || y < b.minY || y > b.maxY;

        // Every point drawn so far, by grid cell a spacing across: its line,
        // and how far along that line it is.
        const columns = Math.ceil((b.maxX - b.minX) / separation) + 1;
        const rows = Math.ceil((b.maxY - b.minY) / separation) + 1;
        const grid: number[][] = Array.from({ length: columns * rows }, () => []);
        const px: number[] = [];
        const py: number[] = [];
        const pLine: number[] = [];
        const pAlong: number[] = [];
        const removed: boolean[] = [];
        const cellOf = (x: number, y: number) =>
            Math.floor((y - b.minY) / separation) * columns + Math.floor((x - b.minX) / separation);
        const add = (x: number, y: number, line: number, along: number): number => {
            const id = px.length;
            px.push(x);
            py.push(y);
            pLine.push(line);
            pAlong.push(along);
            removed.push(false);
            grid[cellOf(x, y)].push(id);
            return id;
        };
        /** Whether any point drawn is nearer `limit` to (x, y), other than `line`'s own nearby ones. */
        const near = (x: number, y: number, limit: number, line = -1, along = 0): boolean => {
            const column = Math.floor((x - b.minX) / separation);
            const row = Math.floor((y - b.minY) / separation);
            const limit2 = limit * limit;
            for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++) {
                for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c++) {
                    for (const id of grid[r * columns + c]) {
                        if (removed[id]) continue;
                        if (pLine[id] === line && Math.abs(pAlong[id] - along) < ownReach) continue;
                        const dx = px[id] - x;
                        const dy = py[id] - y;
                        if (dx * dx + dy * dy < limit2) return true;
                    }
                }
            }
            return false;
        };

        const lines: Point[][] = [];
        let total = 0;
        const a = { x: 0, y: 0 };
        const m = { x: 0, y: 0 };

        /**
         * Traces from `start` one way along the flow - by the midpoint method -
         * until it comes near another line, or round to meet itself, or leaves.
         */
        const trace = (start: Point, direction: 1 | -1, line: number, ids: number[]): Point[] => {
            const points: Point[] = [];
            let x = start.x;
            let y = start.y;
            let along = 0;
            while (total < MAX_ITEMS * 4) {
                if (!flow(x, y, a)) break;
                if (!flow(x + (a.x * step * direction) / 2, y + (a.y * step * direction) / 2, m)) break;
                const nx = x + m.x * step * direction;
                const ny = y + m.y * step * direction;
                along += step * direction;
                if (outside(nx, ny) || near(nx, ny, tooClose, line, along)) break;
                points.push({ x: nx, y: ny });
                ids.push(add(nx, ny, line, along));
                x = nx;
                y = ny;
                total++;
            }
            return points;
        };

        const addLine = (start: Point): boolean => {
            if (outside(start.x, start.y) || near(start.x, start.y, separation * 0.99)) return false;
            const line = lines.length;
            const ids = [add(start.x, start.y, line, 0)];
            const forward = trace(start, 1, line, ids);
            const backward = trace(start, -1, line, ids);
            const points = [...backward.reverse(), start, ...forward];
            // Stubs read as noise.
            if (points.length * step < 1.5 * separation) {
                for (const id of ids) removed[id] = true;
                return false;
            }
            lines.push(points);
            return true;
        };

        // Seeds a spacing out to either side of each line, then anywhere left uncovered.
        const queue: number[] = [];
        const every = Math.max(1, Math.round(separation / step / 2));
        const spread = () => {
            while (queue.length > 0) {
                const points = lines[queue.shift()!];
                for (let i = 0; i < points.length; i += every) {
                    const before = points[Math.max(0, i - 1)];
                    const after = points[Math.min(points.length - 1, i + 1)];
                    const tx = after.x - before.x;
                    const ty = after.y - before.y;
                    const size = Math.hypot(tx, ty) || 1;
                    for (const side of [1, -1]) {
                        const start = {
                            x: points[i].x - (ty / size) * separation * side,
                            y: points[i].y + (tx / size) * separation * side,
                        };
                        if (addLine(start)) queue.push(lines.length - 1);
                    }
                }
            }
        };
        for (let y = b.minY + separation / 2; y <= b.maxY; y += separation) {
            for (let x = b.minX + separation / 2; x <= b.maxX; x += separation) {
                if (addLine({ x, y })) {
                    queue.push(lines.length - 1);
                    spread();
                }
            }
        }
        // Points every fraction of a millimetre are more than a pen needs.
        return lines.map((line) => simplify(line, 0.005));
    });
}

export function swirls(rings: Point[][], spacing: number, swirlSize: number, angleDegrees: number, seed: number): Point[][] {
    if (!(spacing > 0) || !(swirlSize > 0)) return [];
    return clipToRegion(swirlSheet(spacing, swirlSize, angleDegrees, seed), regionOf(rings));
}

/** The eight ways a trace can run on the grid, at 45° steps. */
const DIRECTIONS: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/**
 * A circuit board across the card: traces on a grid `spacing` apart, running
 * straight and turning by 45°, each with a round pad at one end and a pad or
 * a via - a ring round a hole - at the other. `density` is how much of the
 * card, in percent, the traces try to cover; `seed` lays them out. Traces
 * never cross or touch: each grid point carries one, and two diagonal steps
 * never cross.
 */
function circuitSheet(spacing: number, density: number, angleDegrees: number, seed: number): Point[][] {
    return sheet(`circuit:${spacing}:${density}:${angleDegrees}:${seed}`, () => {
        const f = frame(angleDegrees);
        const b = cardBounds(f);
        const first = { x: Math.floor(b.minX / spacing), y: Math.floor(b.minY / spacing) };
        const last = { x: Math.ceil(b.maxX / spacing), y: Math.ceil(b.maxY / spacing) };
        const columns = last.x - first.x + 1;
        const rows = last.y - first.y + 1;
        if (columns * rows > MAX_ITEMS) return [];

        const card = [CARD_POLYGON as Point[]];
        const at = (i: number, j: number): Point => f.toCard({ x: i * spacing, y: j * spacing });
        const index = (i: number, j: number) => (j - first.y) * columns + (i - first.x);
        const usable = new Uint8Array(columns * rows);
        const nodes: [number, number][] = [];
        for (let j = first.y; j <= last.y; j++) {
            for (let i = first.x; i <= last.x; i++) {
                if (pointInRings(at(i, j), card)) {
                    usable[index(i, j)] = 1;
                    nodes.push([i, j]);
                }
            }
        }
        if (nodes.length === 0) return [];

        const rand = random(seed);
        for (let k = nodes.length - 1; k > 0; k--) {
            const swap = Math.floor(rand() * (k + 1));
            [nodes[k], nodes[swap]] = [nodes[swap], nodes[k]];
        }

        const taken = new Uint8Array(columns * rows);
        // A diagonal step by the cell it crosses, so the other diagonal there is not taken too.
        const crossed = new Set<number>();
        const free = (i: number, j: number) => i >= first.x && i <= last.x && j >= first.y && j <= last.y
            && usable[index(i, j)] === 1 && taken[index(i, j)] === 0;
        const cellOf = (i: number, j: number, di: number, dj: number) => index(Math.min(i, i + di), Math.min(j, j + dj));

        const target = (Math.min(100, Math.max(0, density)) / 100) * 0.7 * nodes.length;
        let covered = 0;
        const padRadius = 0.3 * spacing;
        const paths: Point[][] = [];

        for (const [si, sj] of nodes) {
            if (covered >= target) break;
            if (!free(si, sj)) continue;
            // Mostly level and upright, now and then diagonal.
            let direction = rand() < 0.7 ? 2 * Math.floor(rand() * 4) : 2 * Math.floor(rand() * 4) + 1;
            const route: [number, number][] = [[si, sj]];
            taken[index(si, sj)] = 1;
            const length = 4 + Math.floor(rand() * 24);
            while (route.length < length) {
                const [ci, cj] = route[route.length - 1];
                const turn = rand();
                // Straight on mostly; otherwise a 45° turn either way, trying the rest if blocked.
                const order = turn < 0.8
                    ? [0, 1, -1]
                    : turn < 0.9 ? [1, 0, -1] : [-1, 0, 1];
                let moved = false;
                for (const change of order) {
                    const d = (direction + change + 8) % 8;
                    const [di, dj] = DIRECTIONS[d];
                    const [ni, nj] = [ci + di, cj + dj];
                    if (!free(ni, nj)) continue;
                    const diagonal = di !== 0 && dj !== 0;
                    if (diagonal && crossed.has(cellOf(ci, cj, di, dj))) continue;
                    if (diagonal) crossed.add(cellOf(ci, cj, di, dj));
                    taken[index(ni, nj)] = 1;
                    route.push([ni, nj]);
                    direction = d;
                    moved = true;
                    break;
                }
                if (!moved) break;
            }
            if (route.length < 3) continue;
            covered += route.length;

            // Only the corners, the straight runs between them one line each.
            const corners = route.filter((node, k) => {
                if (k === 0 || k === route.length - 1) return true;
                const [pi, pj] = route[k - 1];
                const [ni, nj] = route[k + 1];
                return node[0] - pi !== ni - node[0] || node[1] - pj !== nj - node[1];
            }).map(([i, j]) => at(i, j));
            // The trace stops at its pads' edges rather than running into them.
            const trim = (from: Point, towards: Point) => {
                const d = Math.hypot(towards.x - from.x, towards.y - from.y);
                return { x: from.x + ((towards.x - from.x) * padRadius) / d, y: from.y + ((towards.y - from.y) * padRadius) / d };
            };
            const trace = [...corners];
            trace[0] = trim(corners[0], corners[1]);
            trace[trace.length - 1] = trim(corners[corners.length - 1], corners[corners.length - 2]);
            paths.push(trace);

            const start = corners[0];
            const end = corners[corners.length - 1];
            paths.push(circle(start, padRadius));
            paths.push(circle(end, padRadius));
            if (rand() < 0.35) paths.push(circle(end, 0.4 * padRadius, 10));
        }
        return paths;
    });
}

export function circuit(rings: Point[][], spacing: number, density: number, angleDegrees: number, seed: number): Point[][] {
    if (!(spacing > 0)) return [];
    return clipToRegion(circuitSheet(spacing, density, angleDegrees, seed), regionOf(rings));
}
