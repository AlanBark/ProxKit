import { CARD_DIMENSIONS } from "../../types/card";
import { CARD_POLYGON } from "./card";
import { MAX_ITEMS, cardBounds, frame, random, sheet, simplify } from "./fills";
import { pointInRings } from "./geometry";
import { clipToRegion, regionOf } from "./regions";
import type { Point } from "./types";

/**
 * Music: staves of notes flowing across the card, or notes scattered loose.
 *
 * Every symbol is drawn in staff spaces - the gap between two staff lines, a
 * quarter of the staff's height - with x along the staff and y across it,
 * down, the middle line at 0. Each staff is a wave, and its symbols are bent
 * along it, so stems stand square to the lines wherever they run. Solid parts
 * - note heads, beams, rests - are filled with pen lines.
 *
 * Shapes and proportions follow engraved music (SMuFL's Bravura): heads 1.18
 * spaces wide and tilted, stems 3.5 spaces, beams half a space thick and
 * three quarters apart. Every stem goes up, as one voice's do, so the music
 * reads as a pattern rather than a jumble.
 */

export const MUSIC_STAVES = 0;
export const MUSIC_SCATTERED = 1;

/** The pen's line, in mm: solid parts are filled with lines this far apart, kept half of it inside their edge. */
const INK = 0.4;
/** A staff's wavelength, in staff heights. */
const WAVELENGTH = 14;
/** How steeply the staves rise and fall at 100% wave, as a slope; the wave goes to twice that. */
const SLOPE_PER_WAVE = 0.55;
/** How far each staff's wave is behind the one above, in radians, so the crests run across the card at a slant. */
const WAVE_LAG = 0.3;
/** The furthest a slur sags below the line between its ends, in staff spaces. */
const SLUR_SAG = 1.6;
/** Beats in a bar: common time. */
const BEATS = 4;

const pt = (x: number, y: number): Point => ({ x, y });

/**
 * How far apart solid parts' pen lines are, in staff spaces: the pen's width,
 * or closer at small sizes, which call for a finer pen - so they stay solid.
 */
const penStep = (space: number) => Math.min(INK / space, 0.3);

/**
 * A smooth curve through the points: a centripetal Catmull-Rom spline, which
 * neither overshoots nor loops where the points bunch up.
 */
function spline(points: Point[], steps = 8): Point[] {
    if (points.length < 3) return points;
    const n = points.length;
    // Ends extended straight on, so the curve starts and finishes heading along them.
    const at = (i: number): Point => {
        if (i < 0) return pt(2 * points[0].x - points[1].x, 2 * points[0].y - points[1].y);
        if (i >= n) return pt(2 * points[n - 1].x - points[n - 2].x, 2 * points[n - 1].y - points[n - 2].y);
        return points[i];
    };
    const knot = (a: Point, b: Point) => Math.max(1e-6, Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)));
    const mix = (a: Point, b: Point, ta: number, tb: number, t: number): Point => {
        const w = (t - ta) / (tb - ta);
        return pt(a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w);
    };
    const out: Point[] = [points[0]];
    for (let i = 0; i + 1 < n; i++) {
        const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        const t0 = 0;
        const t1 = t0 + knot(p0, p1);
        const t2 = t1 + knot(p1, p2);
        const t3 = t2 + knot(p2, p3);
        for (let s = 1; s <= steps; s++) {
            const t = t1 + ((t2 - t1) * s) / steps;
            // Barry and Goldman's pyramid.
            const a1 = mix(p0, p1, t0, t1, t);
            const a2 = mix(p1, p2, t1, t2, t);
            const a3 = mix(p2, p3, t2, t3, t);
            const b1 = mix(a1, a2, t0, t2, t);
            const b2 = mix(a2, a3, t1, t3, t);
            out.push(mix(b1, b2, t1, t2, t));
        }
    }
    return out;
}

/** An oval: half its width and height, and how far it is tilted, in degrees clockwise as seen. */
interface Oval {
    a: number;
    b: number;
    tilt: number;
}

/** The point on an oval round `c` in the direction `angle`, in radians. */
function onOval(c: Point, oval: Oval, angle: number, grow = 0): Point {
    const psi = angle - (oval.tilt * Math.PI) / 180;
    const a = Math.max(0.01, oval.a + grow);
    const b = Math.max(0.01, oval.b + grow);
    const r = (a * b) / Math.hypot(b * Math.cos(psi), a * Math.sin(psi));
    return pt(c.x + r * Math.cos(angle), c.y + r * Math.sin(angle));
}

const AROUND = 32;

/** A solid oval: once round its edge, then spiralling in to its middle. */
function solidOval(c: Point, oval: Oval, ink: number): Point[] {
    const h = ink / 2;
    // Turns a pen apart across the oval's length, so it is solid end to end as well as across.
    const turns = Math.max(1, Math.ceil((Math.max(oval.a, oval.b) - h) / ink));
    const path: Point[] = [];
    for (let i = 0; i <= AROUND * (turns + 1); i++) {
        const angle = (2 * Math.PI * i) / AROUND;
        const inward = i <= AROUND ? 0 : (i - AROUND) / (AROUND * turns);
        const edge = onOval(c, oval, angle, -h);
        path.push(pt(c.x + (edge.x - c.x) * (1 - inward), c.y + (edge.y - c.y) * (1 - inward)));
    }
    return path;
}

/** An oval ring: solid between its edge and the hole, which is left clear. */
function hollowOval(c: Point, outer: Oval, hole: Oval, ink: number): Point[] {
    const h = ink / 2;
    let widest = 0;
    for (let i = 0; i < AROUND; i++) {
        const angle = (2 * Math.PI * i) / AROUND;
        const o = onOval(c, outer, angle, -h);
        const n = onOval(c, hole, angle, h);
        widest = Math.max(widest, Math.hypot(o.x - n.x, o.y - n.y));
    }
    const turns = Math.max(1, Math.ceil(widest / ink));
    const path: Point[] = [];
    for (let i = 0; i <= AROUND * (turns + 2); i++) {
        const angle = (2 * Math.PI * i) / AROUND;
        // Once round the edge, spiralling in, and once round the hole.
        const t = Math.min(1, Math.max(0, (i - AROUND) / (AROUND * turns)));
        const o = onOval(c, outer, angle, -h);
        const n = onOval(c, hole, angle, h);
        // Where the pen is too broad to leave the hole, the ring is solid.
        const r = Math.min(1, Math.hypot(n.x - c.x, n.y - c.y) / Math.max(1e-9, Math.hypot(o.x - c.x, o.y - c.y)));
        const w = 1 - t + t * r;
        path.push(pt(c.x + (o.x - c.x) * w, c.y + (o.y - c.y) * w));
    }
    return path;
}

function solidDot(c: Point, radius: number, ink: number): Point[] {
    return solidOval(c, { a: radius, b: radius, tilt: 0 }, ink);
}

/**
 * A solid band from `a` to `b`, `thickness` across towards `side` (1 down,
 * -1 up): pen lines along it, joined at alternate ends into one stroke.
 */
function solidBand(a: Point, b: Point, thickness: number, side: number, ink: number): Point[] {
    const h = ink / 2;
    const inner = thickness - ink;
    const lines = inner <= 0 ? 1 : Math.ceil(inner / ink) + 1;
    const path: Point[] = [];
    for (let i = 0; i < lines; i++) {
        const off = side * (lines === 1 ? thickness / 2 : h + (inner * i) / (lines - 1));
        const from = pt(a.x, a.y + off);
        const to = pt(b.x, b.y + off);
        path.push(...(i % 2 === 0 ? [from, to] : [to, from]));
    }
    return path;
}

/** A solid box, `x0` to `x1` along and `y0` to `y1` across. */
function solidBox(x0: number, x1: number, y0: number, y1: number, ink: number): Point[] {
    const h = ink / 2;
    return solidBand(pt(x0 + h, y0), pt(x1 - h, y0), y1 - y0, 1, ink);
}

/**
 * Solid between two edges, point for point - a stroke that swells and thins
 * as they part and meet. Pen lines from one edge across to the other, half a
 * pen in from each so the ink keeps to the shape, joined at alternate ends
 * into one stroke.
 */
function solidBetween(edge: Point[], other: Point[], ink: number): Point[] {
    let widest = 0;
    for (let i = 0; i < edge.length; i++) widest = Math.max(widest, Math.hypot(edge[i].x - other[i].x, edge[i].y - other[i].y));
    const from = widest > 0 ? Math.min(0.5, ink / 2 / widest) : 0.5;
    const lines = Math.max(1, Math.ceil((widest - ink) / ink));
    const path: Point[] = [];
    for (let k = 0; k <= lines; k++) {
        const t = from + ((1 - 2 * from) * k) / lines;
        const line = edge.map((e, i) => pt(e.x + (other[i].x - e.x) * t, e.y + (other[i].y - e.y) * t));
        path.push(...(k % 2 === 0 ? line : line.reverse()));
    }
    return path;
}

/**
 * An arch from `a` to `b`, bowed `bow` square to the line between them (down
 * if positive, as `a` is left of `b`), swelling to `thickness` in the middle
 * and fine at its ends: a slur.
 */
function crescent(a: Point, b: Point, bow: number, thickness: number, ink: number): Point[] {
    const steps = 18;
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const normal = pt(-(b.y - a.y) / length, (b.x - a.x) / length);
    const arc = (height: number) => Array.from({ length: steps + 1 }, (_, i) => {
        const t = i / steps;
        const lift = 4 * t * (1 - t) * height;
        return pt(a.x + (b.x - a.x) * t + normal.x * lift, a.y + (b.y - a.y) * t + normal.y * lift);
    });
    // The pen's own width is most of a slur's: the edges are half a pen outside it.
    const grow = Math.sign(bow) * (ink / 2);
    return solidBetween(arc(bow + grow), arc(bow - Math.sign(bow) * thickness - grow), ink);
}

/* ---- Symbols ---- */

/** A black head, and a half note's, which has a hole the shape of a lens. */
const BLACK: Oval = { a: 0.62, b: 0.42, tilt: -20 };
const HALF_HOLE: Oval = { a: 0.5, b: 0.15, tilt: -35 };
const WHOLE: Oval = { a: 0.8, b: 0.5, tilt: 0 };
const WHOLE_HOLE: Oval = { a: 0.4, b: 0.27, tilt: 55 };
/** Where a stem meets its head: on the head's right going up, its left going down. */
const STEM_X = 0.56;
const STEM = 3.5;
const BEAM = 0.5;
const BEAM_GAP = 0.75;

/** A treble clef with its curl round the G line (y = 1) and its stem at x. */
function trebleClef(x: number, ink: number): Point[][] {
    const at = (points: [number, number][]) => points.map(([px, py]) => pt(x + px, py));
    const body = spline(at([
        // From the middle of the curl, round it and out...
        [0.32, 1.12], [0.05, 0.72], [0.38, 0.1], [0.98, 0.35], [1.22, 1.05], [0.95, 1.82], [0.12, 2.28],
        [-0.78, 2.0], [-1.18, 1.2], [-0.95, 0.35],
        // ...up across the stem to the loop above the staff...
        [-0.25, -0.5], [0.45, -1.3], [0.78, -2.25], [0.62, -3.15], [0.3, -3.55], [-0.05, -3.1], [-0.12, -2.2],
        // ...and down the stem below it, hooking back.
        [0.02, -0.9], [0.17, 1.0], [0.3, 2.9], [0.2, 3.55], [-0.2, 3.8], [-0.55, 3.55],
    ]), 7);
    // The heavy side of the curl, as an engraver's broad pen leaves it: solid
    // in from the curl's outside, swelling round its bottom.
    const heavy = solidBetween(
        spline(at([[0.98, 0.35], [1.22, 1.05], [0.95, 1.82], [0.12, 2.28], [-0.78, 2.0], [-1.18, 1.2]]), 7),
        spline(at([[0.98, 0.35], [0.98, 1.05], [0.75, 1.6], [0.12, 1.95], [-0.62, 1.76], [-1.18, 1.2]]), 7),
        ink,
    );
    return [body, heavy, solidDot(pt(x - 0.42, 3.35), 0.3, ink)];
}

/** Common time: a C across the middle two spaces, heavy down its back. */
function commonTime(x: number, ink: number): Point[][] {
    const arc = (thin: number) => Array.from({ length: 25 }, (_, i) => {
        const along = i / 24;
        const angle = ((-55 - 250 * along) * Math.PI) / 180;
        const swell = 1 - thin * Math.sin(Math.PI * along) ** 2;
        return pt(x + 0.8 * swell * Math.cos(angle), (1 - (1 - swell) * 0.6) * Math.sin(angle));
    });
    return [solidBetween(arc(0), arc(0.38), ink), solidDot(pt(x + 0.5, -0.62), 0.24, ink)];
}

/** A sharp, flat or natural for a note at `y`, centred on `x`. */
function accidental(kind: number, x: number, y: number, ink: number): Point[][] {
    if (kind === 1) {
        return [
            [pt(x - 0.3, y - 1.3), pt(x - 0.3, y + 1.45)],
            [pt(x + 0.3, y - 1.45), pt(x + 0.3, y + 1.3)],
            solidBand(pt(x - 0.62, y - 0.3), pt(x + 0.62, y - 0.68), 0.32, 1, ink),
            solidBand(pt(x - 0.62, y + 0.5), pt(x + 0.62, y + 0.12), 0.32, 1, ink),
        ];
    }
    if (kind === 2) {
        return [
            [pt(x - 0.32, y - 1.85), pt(x - 0.32, y + 0.55)],
            spline([pt(x - 0.32, y + 0.55), pt(x + 0.22, y + 0.1), pt(x + 0.36, y - 0.32), pt(x + 0.12, y - 0.52), pt(x - 0.32, y - 0.2)], 6),
            spline([pt(x - 0.32, y + 0.3), pt(x + 0.08, y), pt(x + 0.2, y - 0.3)], 6),
        ];
    }
    return [
        [pt(x - 0.25, y - 1.4), pt(x - 0.25, y + 0.5)],
        [pt(x + 0.25, y - 0.5), pt(x + 0.25, y + 1.4)],
        solidBand(pt(x - 0.25, y - 0.32), pt(x + 0.25, y - 0.48), 0.28, 1, ink),
        solidBand(pt(x - 0.25, y + 0.32), pt(x + 0.25, y + 0.16), 0.28, 1, ink),
    ];
}

/** A rest of `d` sixteenths at `x`. */
function rest(d: number, x: number, ink: number): Point[][] {
    if (d >= 16) return [solidBox(x - 0.62, x + 0.62, -1, -0.5, ink)];
    if (d >= 8) return [solidBox(x - 0.62, x + 0.62, -0.5, 0, ink)];
    if (d >= 4) {
        return [
            [pt(x - 0.18, -1.55), pt(x + 0.36, -0.82), pt(x - 0.22, -0.18), pt(x + 0.34, 0.52)],
            [pt(x - 0.04, -1.3), pt(x + 0.22, -0.82), pt(x - 0.06, -0.22), pt(x + 0.18, 0.3)],
            spline([pt(x + 0.34, 0.52), pt(x - 0.12, 0.42), pt(x - 0.34, 0.8), pt(x - 0.18, 1.22), pt(x + 0.06, 1.5)], 6),
        ];
    }
    return [
        solidDot(pt(x - 0.3, -0.52), 0.24, ink),
        spline([pt(x - 0.3, -0.32), pt(x - 0.05, -0.28), pt(x + 0.18, -0.4), pt(x + 0.38, -0.68)], 6),
        [pt(x + 0.38, -0.68), pt(x - 0.08, 1.05)],
    ];
}

/**
 * A flag hanging from the top of a stem at `end`: a sweep out and back, solid
 * between its outer edge and its inner one, which meet at the tip - heavy
 * where it leaves the stem, fine at its end. A sixteenth's second sits a beam
 * gap lower, and shorter.
 */
function flag(end: Point, level: number, ink: number): Point[] {
    const y0 = end.y + level * BEAM_GAP;
    const length = level > 0 ? 0.8 : 1;
    const at = (points: [number, number][]) =>
        spline(points.map(([x, y]) => pt(end.x + x, y0 + y * length)), 6);
    return solidBetween(
        at([[0, 0], [0.1, 0.45], [0.48, 0.95], [0.88, 1.55], [0.98, 2.2], [0.78, 2.85]]),
        at([[0, 0.85], [0.28, 1.15], [0.6, 1.6], [0.78, 2.1], [0.8, 2.5], [0.78, 2.85]]),
        ink,
    );
}

/** A note, chord or rest laid out along a staff. */
interface Note {
    /** Where its head is, along the staff. */
    x: number;
    /** Its heads, in half spaces below the middle line; none for a rest. */
    heads: number[];
    /** How long it lasts, in sixteenths. */
    d: number;
    dotted: boolean;
    /** None, a sharp, a flat or a natural. */
    accidental: number;
    /** The beamed group it is in, or -1. */
    group: number;
}

const headY = (p: number) => p / 2;

/** Ledger lines for the heads above or below the staff. */
function ledgers(note: Note): Point[][] {
    const half = note.d >= 16 ? 1.15 : 0.95;
    const lines: Point[][] = [];
    const top = Math.min(...note.heads);
    const bottom = Math.max(...note.heads);
    for (let p = -6; p >= top; p -= 2) lines.push([pt(note.x - half, headY(p)), pt(note.x + half, headY(p))]);
    for (let p = 6; p <= bottom; p += 2) lines.push([pt(note.x - half, headY(p)), pt(note.x + half, headY(p))]);
    return lines;
}

/** Heads, ledger lines, dots and accidentals - all but stems, flags and beams. */
function noteBody(note: Note, ink: number): Point[][] {
    if (note.heads.length === 0) return rest(note.d, note.x, ink);
    const strokes = ledgers(note);
    for (const p of note.heads) {
        const c = pt(note.x, headY(p));
        if (note.d >= 16) strokes.push(hollowOval(c, WHOLE, WHOLE_HOLE, ink));
        else if (note.d >= 8) strokes.push(hollowOval(c, BLACK, HALF_HOLE, ink));
        else strokes.push(solidOval(c, BLACK, ink));
        if (note.dotted) {
            // In the space beside the head, or the one above if the head is on a line.
            const y = p % 2 === 0 ? headY(p) - 0.5 : headY(p);
            strokes.push(solidDot(pt(note.x + (note.d >= 16 ? 1.3 : 1.05), y), 0.2, ink));
        }
    }
    if (note.accidental > 0) strokes.push(...accidental(note.accidental, note.x - 1.55, headY(note.heads[0]), ink));
    return strokes;
}

/** A lone note's stem, up from its lowest head, and its flags. */
function stemAndFlags(note: Note, ink: number): Point[][] {
    if (note.heads.length === 0 || note.d >= 16) return [];
    const top = headY(Math.min(...note.heads));
    const bottom = headY(Math.max(...note.heads));
    // Up to the middle line at least, from heads below the staff.
    const end = Math.min(top - STEM, 0);
    const x = note.x + STEM_X;
    const strokes: Point[][] = [[pt(x, bottom - 0.12), pt(x, end)]];
    // An eighth's flag, and a sixteenth's two.
    const flags = note.d < 2 ? 2 : note.d < 4 ? 1 : 0;
    for (let level = 0; level < flags; level++) strokes.push(flag(pt(x, end), level, ink));
    return strokes;
}

/** A beamed group's stems and the beam across their tops, sloping a little with the tune. */
function beamed(notes: Note[], ink: number): Point[][] {
    const xs = notes.map((note) => note.x + STEM_X);
    const top = notes.map((note) => headY(Math.min(...note.heads)));
    const bottom = notes.map((note) => headY(Math.max(...note.heads)));
    const run = xs[xs.length - 1] - xs[0];
    const slope = Math.max(-0.2, Math.min(0.2, (0.5 * (top[top.length - 1] - top[0])) / run));
    // No stem shorter than this, so the beam clears the highest head.
    const shortest = notes.some((note) => note.d === 1) ? STEM - 0.25 : STEM - 0.5;
    let c = Infinity;
    for (let i = 0; i < notes.length; i++) c = Math.min(c, top[i] - shortest - slope * (xs[i] - xs[0]));
    const beamAt = (x: number) => c + slope * (x - xs[0]);
    const strokes: Point[][] = notes.map((_, i) => [pt(xs[i], bottom[i] - 0.12), pt(xs[i], beamAt(xs[i]))]);
    strokes.push(solidBand(pt(xs[0], beamAt(xs[0])), pt(xs[xs.length - 1], beamAt(xs[xs.length - 1])), BEAM, 1, ink));

    // Sixteenths' second beams: joining neighbours, or a stub towards the note before.
    const second = (x0: number, x1: number) => solidBand(
        pt(x0, beamAt(x0) + BEAM_GAP), pt(x1, beamAt(x1) + BEAM_GAP), BEAM, 1, ink,
    );
    for (let i = 0; i < notes.length; i++) {
        if (notes[i].d !== 1) continue;
        const before = i > 0 && notes[i - 1].d === 1;
        const after = i + 1 < notes.length && notes[i + 1].d === 1;
        if (after) strokes.push(second(xs[i], xs[i + 1]));
        if (!before && !after) strokes.push(i > 0 ? second(xs[i] - 1.1, xs[i]) : second(xs[i], xs[i] + 1.1));
    }
    return strokes;
}

/** A slur under the heads of a group, away from the stems; none if it would have to sag too far. */
function slur(notes: Note[], ink: number): Point[] | null {
    const clear = (note: Note) => headY(Math.max(...note.heads)) + 0.85;
    const first = notes[0];
    const last = notes[notes.length - 1];
    const a = pt(first.x + 0.1, clear(first));
    const b = pt(last.x - 0.1, clear(last));
    let bow = 0.45 + 0.05 * (b.x - a.x);
    for (const note of notes.slice(1, -1)) {
        const t = (note.x - a.x) / (b.x - a.x);
        const line = a.y + (b.y - a.y) * t;
        bow = Math.max(bow, (clear(note) - line) / (4 * t * (1 - t)) + 0.2);
    }
    if (bow > SLUR_SAG) return null;
    return crescent(a, b, bow, 0.22, ink);
}

/** Stems, flags, beams and slurs for the notes, by group. */
function noteStems(notes: Note[], ink: number, slurred: Set<number>): Point[][] {
    const strokes: Point[][] = [];
    const groups = new Map<number, Note[]>();
    for (const note of notes) {
        if (note.group < 0 || note.heads.length === 0) strokes.push(...stemAndFlags(note, ink));
        else groups.set(note.group, [...(groups.get(note.group) ?? []), note]);
    }
    for (const [group, members] of groups) {
        if (members.length === 1) {
            strokes.push(...stemAndFlags(members[0], ink));
            continue;
        }
        strokes.push(...beamed(members, ink));
        if (slurred.has(group)) {
            const curve = slur(members, ink);
            if (curve) strokes.push(curve);
        }
    }
    return strokes;
}

/* ---- Rhythm ---- */

interface Beat {
    rest?: boolean;
    d: number;
    dotted?: boolean;
    chord?: boolean;
}

/** A rhythm lasting one or more beats, and how likely it is: busier ones more so the denser the music. */
interface Figure {
    beats: number;
    beamed: boolean;
    /** The beats in the bar it may start on, if not any. */
    on?: number[];
    weight: (busy: number) => number;
    notes: Beat[];
}

const FIGURES: Figure[] = [
    { beats: 1, beamed: false, weight: () => 1, notes: [{ d: 4 }] },
    { beats: 1, beamed: false, weight: () => 0.35, notes: [{ d: 4, chord: true }] },
    { beats: 1, beamed: true, weight: (t) => 0.4 + 1.2 * t, notes: [{ d: 2 }, { d: 2 }] },
    { beats: 1, beamed: true, weight: (t) => 1.4 * t * t, notes: [{ d: 1 }, { d: 1 }, { d: 1 }, { d: 1 }] },
    { beats: 1, beamed: true, weight: (t) => 0.7 * t, notes: [{ d: 2 }, { d: 1 }, { d: 1 }] },
    { beats: 1, beamed: true, weight: (t) => 0.7 * t, notes: [{ d: 1 }, { d: 1 }, { d: 2 }] },
    { beats: 1, beamed: true, weight: (t) => 0.5 * t, notes: [{ d: 3, dotted: true }, { d: 1 }] },
    { beats: 1, beamed: false, weight: () => 0.3, notes: [{ rest: true, d: 2 }, { d: 2 }] },
    { beats: 1, beamed: false, weight: (t) => 0.15 + 0.4 * (1 - t), notes: [{ rest: true, d: 4 }] },
    { beats: 2, beamed: false, on: [0, 2], weight: (t) => 0.2 + 1.2 * (1 - t), notes: [{ d: 8 }] },
    { beats: 2, beamed: false, on: [0, 2], weight: (t) => 0.3 * (1 - t), notes: [{ rest: true, d: 8 }] },
    { beats: 2, beamed: false, on: [0, 2], weight: () => 0.45, notes: [{ d: 6, dotted: true }, { d: 2 }] },
    { beats: 3, beamed: false, on: [0], weight: (t) => 0.5 * (1 - t), notes: [{ d: 12, dotted: true }] },
    { beats: 4, beamed: false, on: [0], weight: (t) => 0.6 * (1 - t) ** 2, notes: [{ d: 16 }] },
    { beats: 4, beamed: false, on: [0], weight: (t) => 0.12 * (1 - t) ** 2, notes: [{ rest: true, d: 16 }] },
];

/** How far along the staff a note takes, by how long it lasts: longer notes more room, though not in proportion. */
const advance = (d: number, dotted: boolean) => 1.0 + 1.25 * Math.sqrt(d) + (dotted ? 0.6 : 0);

/** A tune that wanders by steps and leaps between `top` and `bottom`, drawn back towards the middle of them. */
function melody(rand: () => number, top: number, bottom: number) {
    const middle = (top + bottom) / 2;
    let p = Math.round(middle + ((rand() - 0.5) * (bottom - top)) / 2);
    return (leap: boolean): number => {
        const reach = leap ? 4 : 2;
        const step = Math.round(-0.3 * (p - middle) + (rand() * 2 - 1) * reach);
        p = Math.max(top, Math.min(bottom, p + (step === 0 && !leap ? (rand() < 0.5 ? 1 : -1) : step)));
        return p;
    };
}

/** How high and low a staff's tune may go, in half spaces below the middle line, and whether slurs and hairpins may hang under it. */
interface Reach {
    top: number;
    bottom: number;
    under: boolean;
}

/**
 * The music that fits a gap of `gap` staff spaces between staves. Stems rise
 * into the gap above a staff; slurs and hairpins hang into the one below,
 * where the next staff's stems rise. As the gap closes, what hangs under the
 * staff goes first, with the ledger notes below it, and then the tune keeps
 * lower so its stems stop short of the staff above. Closer still, and they
 * are allowed to meet.
 */
function reachFor(gap: number): Reach {
    const under = gap >= 5.5;
    const bottom = under ? 7 : 5;
    // Below the bottom line: slurs and hairpins about 3.25 spaces, or the lowest heads' undersides.
    const below = under ? 3.25 : bottom / 2 + 0.45 - 2;
    // Above the top line, a stem from a head p half spaces down rises 1.5 - p / 2.
    const above = gap - below - 0.25;
    // A tune needs a few notes to move between, so never less than two spaces.
    const top = Math.max(-7, Math.min(bottom - 4, Math.ceil(3 - 2 * above)));
    return { top, bottom, under };
}

function pick<T>(rand: () => number, items: T[], weight: (item: T) => number): T {
    const total = items.reduce((sum, item) => sum + weight(item), 0);
    let r = rand() * total;
    for (const item of items) {
        r -= weight(item);
        if (r <= 0) return item;
    }
    return items[items.length - 1];
}

/**
 * A staff's music from `start` to `end` along it, in staff spaces: the staff
 * itself is drawn separately. A clef and common time, then bars of 4/4 within
 * `reach`. The rhythm comes from `rand` and the tune from `tune`, so the
 * rhythm stays put as the reach changes.
 */
function staffMusic(
    rand: () => number,
    tune: () => number,
    reach: Reach,
    start: number,
    end: number,
    busy: number,
    ink: number,
): Point[][] {
    const strokes: Point[][] = [];
    const clef = start + 1.6;
    strokes.push(...trebleClef(clef, ink), ...commonTime(clef + 2.9, ink));
    let x = clef + 4.6;
    const next = melody(tune, reach.top, reach.bottom);
    const notes: Note[] = [];
    const slurred = new Set<number>();
    let group = 0;

    while (x < end && notes.length < MAX_ITEMS) {
        const bar: Note[] = [];
        for (let beat = 0; beat < BEATS;) {
            const figure = pick(
                rand,
                FIGURES.filter((f) => beat + f.beats <= BEATS && (!f.on || f.on.includes(beat))),
                (f) => f.weight(busy),
            );
            const id = figure.beamed ? group++ : -1;
            if (figure.beamed && rand() < 0.3 && reach.under) slurred.add(id);
            figure.notes.forEach((spec, i) => {
                let heads: number[] = [];
                if (!spec.rest) {
                    const p = next(i === 0);
                    if (spec.chord) {
                        // A third, or a triad, stacked up from a note low enough to fit.
                        const bottom = Math.max(reach.top + 4, Math.min(reach.bottom, p));
                        heads = rand() < 0.5 ? [bottom - 2, bottom] : [bottom - 4, bottom - 2, bottom];
                    } else {
                        heads = [p];
                    }
                }
                const sign = !spec.rest && !spec.chord && rand() < 0.08 ? 1 + Math.floor(rand() * 3) : 0;
                if (sign > 0) x += 1.3;
                const whole = spec.d >= 16;
                const note: Note = {
                    x: x + (whole ? 2.4 : 0.75), heads, d: spec.d, dotted: !!spec.dotted, accidental: sign, group: id,
                };
                bar.push(note);
                x += whole ? 6 : advance(spec.d, !!spec.dotted);
            });
            beat += figure.beats;
        }
        notes.push(...bar);

        // Now and then a hairpin under the bar, growing or dying away.
        if (rand() < 0.15 && reach.under && bar.length > 1) {
            const from = bar[0].x - 0.4;
            const to = Math.min(bar[bar.length - 1].x + 0.6, from + 9);
            const [open, shut] = rand() < 0.5 ? [to, from] : [from, to];
            strokes.push([pt(open, 4.1), pt(shut, 4.65), pt(open, 5.2)]);
        }
        strokes.push([pt(x + 0.2, -2), pt(x + 0.2, 2)]);
        x += 1.5;
    }

    for (const note of notes) strokes.push(...noteBody(note, ink));
    strokes.push(...noteStems(notes, ink, slurred));
    return strokes;
}

/** A path with no step longer than `step`, so it bends smoothly with a staff. */
function densify(path: Point[], step: number): Point[] {
    const out: Point[] = [];
    for (let i = 0; i < path.length; i++) {
        if (i > 0) {
            const a = path[i - 1];
            const b = path[i];
            const pieces = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step);
            for (let k = 1; k < pieces; k++) out.push(pt(a.x + ((b.x - a.x) * k) / pieces, a.y + ((b.y - a.y) * k) / pieces));
        }
        out.push(path[i]);
    }
    return out;
}

/**
 * Staves across the card, `size` mm high and `gap` percent of that apart,
 * flowing along `angleDegrees` in waves - `wave` percent, 100 being a slope
 * of SLOPE_PER_WAVE - and their music, busier the higher `density` is. `seed`
 * writes the music.
 */
function stavesSheet(
    size: number,
    gap: number,
    wave: number,
    density: number,
    angleDegrees: number,
    seed: number,
): Point[][] {
    return sheet(`music:staves:${size}:${gap}:${wave}:${density}:${angleDegrees}:${seed}`, () => {
        const f = frame(angleDegrees);
        const b = cardBounds(f);
        const space = size / 4;
        const ink = penStep(space);
        const k = (2 * Math.PI) / (WAVELENGTH * size);
        const steepest = (Math.max(0, Math.min(200, wave)) / 100) * SLOPE_PER_WAVE;
        const amp = steepest / k;
        const lagStep = amp > 0 ? Math.min(WAVE_LAG, space / amp) : 0;
        const gapSpaces = (Math.max(0, gap) / 100) * 4;
        // Staves are stacked straight across their flow, so where they slope
        // they come closer, square to their lines, by the slope's cosine; and
        // the lag between their waves brings them closer at the crests. Far
        // enough apart that the gap is kept at both.
        const across = (4 + gapSpaces) * space;
        const pitch = Math.max(across * Math.hypot(1, steepest), across + amp * lagStep);
        const reach = reachFor(gapSpaces);
        const phase = random(seed)() * 2 * Math.PI;
        const busy = Math.max(0, Math.min(100, density)) / 100;

        const x0 = b.minX - 2 * space;
        const x1 = b.maxX + 2 * space;
        const dx = Math.min(0.25, space / 4);
        const steps = Math.ceil((x1 - x0) / dx);
        if (steps * ((b.maxY - b.minY) / pitch) > MAX_ITEMS) return [];
        const card = [CARD_POLYGON as Point[]];
        const middle = (b.minY + b.maxY) / 2;
        const first = Math.floor((b.minY - amp - 6 * space - middle) / pitch);
        const last = Math.ceil((b.maxY + amp + 6 * space - middle) / pitch);

        const paths: Point[][] = [];
        for (let row = first; row <= last; row++) {
            const y0 = middle + row * pitch;
            const lag = phase + row * lagStep;
            const yAt = (x: number) => y0 + amp * Math.sin(k * x + lag);
            const slopeAt = (x: number) => amp * k * Math.cos(k * x + lag);

            // Distance along the staff's middle line, every step of the way.
            const xs = new Float64Array(steps + 1);
            const along = new Float64Array(steps + 1);
            for (let i = 0; i <= steps; i++) {
                xs[i] = x0 + i * dx;
                if (i > 0) along[i] = along[i - 1] + Math.hypot(dx, yAt(xs[i]) - yAt(xs[i - 1]));
            }
            /** The point `v` mm across the staff from its middle line, `s` mm along it. */
            const place = (s: number, v: number): Point => {
                let lo = 0;
                let hi = steps;
                while (hi - lo > 1) {
                    const mid = (lo + hi) >> 1;
                    if (along[mid] <= s) lo = mid;
                    else hi = mid;
                }
                const t = Math.max(0, Math.min(1, (s - along[lo]) / (along[hi] - along[lo])));
                const x = xs[lo] + (xs[hi] - xs[lo]) * t;
                const slope = slopeAt(x);
                const length = Math.hypot(1, slope);
                return f.toCard({ x: x - (v * slope) / length, y: yAt(x) + v / length });
            };

            const lines: Point[][] = [];
            for (let line = -2; line <= 2; line++) {
                lines.push(simplify(Array.from({ length: steps + 1 }, (_, i) => place(along[i], line * space)), 0.004));
            }
            // The music starts where the staff comes onto the card.
            let start = -1;
            for (let i = 0; i <= steps; i += 4) {
                if (pointInRings(place(along[i], 0), card)) {
                    start = along[i];
                    break;
                }
            }
            paths.push(...lines);
            if (start < 0) continue;

            // Each staff its own rhythm and tune, by its place from the middle
            // one, so changing the gap or the wave moves the music but keeps it.
            const own = (seed * 1009 + (row + 500)) * 2;
            const music = staffMusic(random(own), random(own + 1), reach, start / space, along[steps] / space, busy, ink);
            for (const stroke of music) {
                const bent = densify(stroke, 0.3).map((p) => place(p.x * space, p.y * space));
                paths.push(simplify(bent, 0.003));
            }
        }
        return paths;
    });
}

/* ---- Scattered ---- */

/** The loose symbols, in staff spaces, each as notes on an unseen staff. */
const MOTIFS: { weight: number; draw: (rand: () => number, ink: number) => Point[][] }[] = [
    { weight: 3, draw: (rand, ink) => notesMotif([[2 + Math.floor(rand() * 3)]], 2, false, ink) },
    { weight: 3, draw: (rand, ink) => notesMotif(rising(rand, 2), 2, true, ink) },
    { weight: 2, draw: (rand, ink) => notesMotif(rising(rand, 4), 1, true, ink) },
    { weight: 1, draw: (rand, ink) => notesMotif(rising(rand, 2), 1, true, ink) },
    { weight: 1.5, draw: (rand, ink) => notesMotif([[1 + Math.floor(rand() * 4)]], 4, false, ink) },
    { weight: 1, draw: (rand, ink) => notesMotif([[1 + Math.floor(rand() * 4)]], 8, false, ink) },
    { weight: 0.5, draw: (_, ink) => notesMotif([[0]], 16, false, ink) },
    { weight: 1, draw: (_, ink) => trebleClef(0, ink) },
    { weight: 0.6, draw: (_, ink) => accidental(1, 0, 0, ink) },
    { weight: 0.6, draw: (_, ink) => accidental(2, 0, 0, ink) },
];

/** Heads for a beamed figure of `count` notes, mostly climbing or falling, all below the middle so the stems go up. */
function rising(rand: () => number, count: number): number[][] {
    const climb = rand() < 0.5 ? -1 : 1;
    let p = climb < 0 ? 4 + Math.floor(rand() * 2) : 1 + Math.floor(rand() * 2);
    return Array.from({ length: count }, () => {
        const head = [p];
        p = Math.max(1, Math.min(6, p + climb * (1 + Math.floor(rand() * 2))));
        return head;
    });
}

function notesMotif(heads: number[][], d: number, beamed: boolean, ink: number): Point[][] {
    const notes: Note[] = heads.map((h, i) => ({
        x: i * advance(d, false) * 0.85, heads: h, d, dotted: false, accidental: 0, group: beamed ? 0 : -1,
    }));
    return [...notes.flatMap((note) => noteBody(note, ink)), ...noteStems(notes, ink, new Set())];
}

/**
 * Notes scattered across the card, apart from each other, leaning about
 * `angleDegrees` and swaying by up to `wave` percent of 40°. Laid out as
 * Bridson's Poisson-disc sampling does, each symbol a disc of its own size.
 */
function scatteredSheet(size: number, wave: number, density: number, angleDegrees: number, seed: number): Point[][] {
    return sheet(`music:scattered:${size}:${wave}:${density}:${angleDegrees}:${seed}`, () => {
        const space = size / 4;
        const ink = penStep(space);
        const rand = random(seed);
        const busy = Math.max(0, Math.min(100, density)) / 100;
        const gap = (0.6 + 4 * (1 - busy)) * space;
        const sway = (Math.max(0, Math.min(200, wave)) / 100) * 40;

        interface Placed { c: Point; r: number }
        const make = () => {
            const motif = pick(rand, MOTIFS, (m) => m.weight);
            const strokes = motif.draw(rand, ink);
            let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
            for (const stroke of strokes) {
                for (const p of stroke) {
                    minX = Math.min(minX, p.x);
                    minY = Math.min(minY, p.y);
                    maxX = Math.max(maxX, p.x);
                    maxY = Math.max(maxY, p.y);
                }
            }
            const scale = space * (0.85 + 0.35 * rand());
            const centre = pt((minX + maxX) / 2, (minY + maxY) / 2);
            const r = 0.5 * Math.hypot(maxX - minX, maxY - minY) * scale * 0.9;
            return { strokes, centre, scale, r, lean: angleDegrees + (rand() * 2 - 1) * sway };
        };

        const width = CARD_DIMENSIONS.width;
        const height = CARD_DIMENSIONS.height;
        const largest = 4.2 * space * 1.2;
        const cell = 2 * largest + gap;
        const columns = Math.ceil((width + 2 * largest) / cell) + 1;
        const rows = Math.ceil((height + 2 * largest) / cell) + 1;
        if (columns * rows > MAX_ITEMS) return [];
        const grid: Placed[][] = Array.from({ length: columns * rows }, () => []);
        const cellOf = (p: Point) => [Math.floor((p.x + largest) / cell), Math.floor((p.y + largest) / cell)];
        const inBounds = (p: Point) => p.x >= -largest && p.x <= width + largest && p.y >= -largest && p.y <= height + largest;
        const fits = (c: Point, r: number) => {
            const [cx, cy] = cellOf(c);
            for (let y = Math.max(0, cy - 1); y <= Math.min(rows - 1, cy + 1); y++) {
                for (let x = Math.max(0, cx - 1); x <= Math.min(columns - 1, cx + 1); x++) {
                    for (const other of grid[y * columns + x]) {
                        if (Math.hypot(other.c.x - c.x, other.c.y - c.y) < other.r + r + gap) return false;
                    }
                }
            }
            return true;
        };

        const paths: Point[][] = [];
        const active: Placed[] = [];
        const place = (c: Point, symbol: ReturnType<typeof make>) => {
            const placed = { c, r: symbol.r };
            const [cx, cy] = cellOf(c);
            grid[cy * columns + cx].push(placed);
            active.push(placed);
            const turn = frame(symbol.lean);
            for (const stroke of symbol.strokes) {
                paths.push(stroke.map((p) => {
                    const local = turn.toCard(pt((p.x - symbol.centre.x) * symbol.scale, (p.y - symbol.centre.y) * symbol.scale));
                    return pt(c.x + local.x, c.y + local.y);
                }));
            }
        };

        place(pt(width * rand(), height * rand()), make());
        let symbol = make();
        while (active.length > 0 && paths.length < MAX_ITEMS) {
            const at = Math.floor(rand() * active.length);
            const from = active[at];
            let done = false;
            for (let tries = 0; tries < 30; tries++) {
                const angle = rand() * 2 * Math.PI;
                const distance = (from.r + symbol.r + gap) * (1 + 0.6 * rand());
                const c = pt(from.c.x + distance * Math.cos(angle), from.c.y + distance * Math.sin(angle));
                if (inBounds(c) && fits(c, symbol.r)) {
                    place(c, symbol);
                    symbol = make();
                    done = true;
                    break;
                }
            }
            if (!done) active.splice(at, 1);
        }
        return paths;
    });
}

/**
 * Music across the region the rings enclose: flowing staves of notes, `gap`
 * percent of their height apart, or notes scattered loose - `size` mm a staff
 * high.
 */
export function music(
    rings: Point[][],
    style: number,
    size: number,
    gap: number,
    wave: number,
    density: number,
    angleDegrees: number,
    seed: number,
): Point[][] {
    if (!(size > 0)) return [];
    const paths = style === MUSIC_SCATTERED
        ? scatteredSheet(size, wave, density, angleDegrees, seed)
        : stavesSheet(size, gap, wave, density, angleDegrees, seed);
    return clipToRegion(paths, regionOf(rings));
}
