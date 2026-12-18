import type { AreaFill, AreaShape, Point } from "./types";
import { clipToConvex } from "./card";
import { shapePaths } from "./geometry";

/**
 * Fill patterns for areas.
 *
 * Each pattern is a registry entry: its settings, and a function that turns an
 * area's rings into pen paths. The editor builds its controls from `params`
 * and the project file stores settings by key, so a new pattern is one more
 * entry here and nothing else.
 */

export interface PatternParam {
    key: string;
    label: string;
    unit: string;
    min: number;
    max: number;
    step: number;
    defaultValue: number;
}

export interface PatternDefinition {
    id: string;
    label: string;
    description: string;
    params: PatternParam[];
    /** Pen paths filling the region `rings` enclose (even-odd), in mm. */
    generate: (rings: Point[][], params: Record<string, number>) => Point[][];
}

/** Slivers shorter than this are skipped: a pen cannot draw them meaningfully. */
const MIN_SEGMENT_MM = 0.05;
/** Guard against a pathological spacing producing an unbounded number of lines. */
const MAX_ROWS = 5000;

const SPACING: PatternParam = {
    key: "spacing",
    label: "Line spacing",
    unit: "mm",
    min: 0.2,
    max: 10,
    step: 0.05,
    defaultValue: 1,
};

const ANGLE: PatternParam = {
    key: "angle",
    label: "Angle",
    unit: "°",
    min: -90,
    max: 90,
    step: 1,
    defaultValue: 45,
};

/**
 * Cosine and sine of an angle in degrees, exact at multiples of 90°.
 *
 * Math.cos(90°) is 6e-17, not 0, which tilts an upright edge by a hair. A
 * scan line landing exactly on that edge then meets it at one end and not the
 * other, and the fill runs along a hole's edge instead of skipping the hole.
 */
function exactCosSin(angleDegrees: number): [number, number] {
    const quarter = angleDegrees / 90;
    if (Number.isInteger(quarter)) {
        const turns = ((quarter % 4) + 4) % 4;
        return ([[1, 0], [0, 1], [-1, 0], [0, -1]] as [number, number][])[turns];
    }
    const radians = (angleDegrees * Math.PI) / 180;
    return [Math.cos(radians), Math.sin(radians)];
}

/**
 * Parallel lines across the region, `spacing` mm apart, at `angleDegrees`
 * anticlockwise from horizontal as seen on the card.
 *
 * The region is turned so the lines run along x, cut with horizontal scan
 * lines, and the pieces turned back. Lines sit on a grid fixed to the card
 * rather than to the area, so two areas with the same settings line up where
 * they meet. Rows alternate direction so the pen ends each line near where the
 * next begins.
 */
export function hatch(rings: Point[][], spacing: number, angleDegrees: number): Point[][] {
    if (!(spacing > 0)) return [];

    // Card y runs down, so "anticlockwise as seen" is a clockwise turn here.
    const [cos, sin] = exactCosSin(angleDegrees);
    const toLocal = (p: Point): Point => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });
    const toCard = (p: Point): Point => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos });

    const local = rings.filter((ring) => ring.length >= 3).map((ring) => ring.map(toLocal));
    if (local.length === 0) return [];

    let minY = Infinity;
    let maxY = -Infinity;
    for (const ring of local) {
        for (const p of ring) {
            minY = Math.min(minY, p.y);
            maxY = Math.max(maxY, p.y);
        }
    }

    const first = Math.ceil(minY / spacing);
    const last = Math.floor(maxY / spacing);
    if (last - first > MAX_ROWS) return [];

    const segments: Point[][] = [];
    let row = 0;

    for (let k = first; k <= last; k++) {
        const y = k * spacing;
        const crossings: number[] = [];

        for (const ring of local) {
            for (let i = 0; i < ring.length; i++) {
                const a = ring[i];
                const b = ring[(i + 1) % ring.length];
                // Half-open, so a vertex exactly on the line counts once and a
                // horizontal edge not at all - which keeps crossings paired.
                if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
                    crossings.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
                }
            }
        }

        crossings.sort((m, n) => m - n);
        const rowSegments: Point[][] = [];
        for (let i = 0; i + 1 < crossings.length; i += 2) {
            if (crossings[i + 1] - crossings[i] < MIN_SEGMENT_MM) continue;
            rowSegments.push([{ x: crossings[i], y }, { x: crossings[i + 1], y }]);
        }
        if (rowSegments.length === 0) continue;

        if (row % 2 === 1) {
            rowSegments.reverse();
            for (const segment of rowSegments) segment.reverse();
        }
        row++;

        for (const segment of rowSegments) segments.push(segment.map(toCard));
    }

    return segments;
}

export const PATTERNS: readonly PatternDefinition[] = [
    {
        id: "none",
        label: "Outline only",
        description: "No fill - just the boundary, if it is drawn",
        params: [],
        generate: () => [],
    },
    {
        id: "hatch",
        label: "Hatch",
        description: "Parallel lines",
        params: [SPACING, ANGLE],
        generate: (rings, p) => hatch(rings, p.spacing, p.angle),
    },
    {
        id: "crosshatch",
        label: "Crosshatch",
        description: "Two sets of parallel lines at right angles",
        params: [SPACING, ANGLE],
        generate: (rings, p) => [
            ...hatch(rings, p.spacing, p.angle),
            ...hatch(rings, p.spacing, p.angle + 90),
        ],
    },
];

/** What a new area is filled with. */
export const DEFAULT_PATTERN = "hatch";

export function getPattern(id: string): PatternDefinition | undefined {
    return PATTERNS.find((pattern) => pattern.id === id);
}

/** A pattern's settings with anything missing or unreadable at its default. */
export function paramsWithDefaults(
    pattern: PatternDefinition,
    params: Record<string, number>
): Record<string, number> {
    const result: Record<string, number> = {};
    for (const param of pattern.params) {
        const value = params[param.key];
        result[param.key] = typeof value === "number" && Number.isFinite(value)
            ? value
            : param.defaultValue;
    }
    return result;
}

export function defaultFill(type: string = DEFAULT_PATTERN): AreaFill {
    const pattern = getPattern(type);
    return { type, params: pattern ? paramsWithDefaults(pattern, {}) : {} };
}

/**
 * The fill switched to another pattern.
 *
 * Every setting is kept, not just the new pattern's: settings the patterns
 * share - spacing, angle - carry across, and switching back restores the rest.
 */
export function withPattern(fill: AreaFill, type: string): AreaFill {
    const pattern = getPattern(type);
    if (!pattern) return fill;
    return { type, params: { ...fill.params, ...paramsWithDefaults(pattern, fill.params) } };
}

/**
 * The pen paths that fill an area - on the card only: past its edge the pen
 * would be drawing on the mat. Unknown patterns fill nothing.
 */
export function areaFillPaths(area: AreaShape): Point[][] {
    const pattern = getPattern(area.fill.type);
    if (!pattern) return [];
    return clipToConvex(pattern.generate(shapePaths(area), paramsWithDefaults(pattern, area.fill.params)));
}
