import type { AreaFill, AreaShape, Point, Shape } from "./types";
import { GEAR_FLANK_DEGREES, GEAR_TEETH, circuit, echoes, gears, honeycomb, swirls } from "./fills";
import { shapePaths } from "./geometry";
import { MUSIC_SCATTERED, MUSIC_STAVES, music } from "./music";
import { insetRegion, regionRings, visibleRegion } from "./regions";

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
    /** A choice between these values, by name, rather than a range to slide along. */
    options?: { value: number; label: string }[];
    /** Shown only while another setting has this value - one that means nothing otherwise. */
    onlyWhen?: { key: string; value: number };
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

/** About a fine pen's line apart, so hatching is a solid fill. */
const SPACING: PatternParam = {
    key: "spacing",
    label: "Line spacing",
    unit: "mm",
    min: 0.2,
    max: 10,
    step: 0.05,
    defaultValue: 0.45,
};

/** The flowing patterns' spacing: drawn as lines, not a fill, and no closer than half a millimetre. */
const FLOW_SPACING: PatternParam = { ...SPACING, min: 0.5, defaultValue: 1 };

/** Hatching's angle: level with the card unless turned. */
const ANGLE: PatternParam = {
    key: "angle",
    label: "Angle",
    unit: "°",
    min: -90,
    max: 90,
    step: 1,
    defaultValue: 0,
};

/**
 * The angle grids are turned to - its own setting rather than the hatching's,
 * as switching patterns carries settings across.
 */
const ROTATION: PatternParam = { ...ANGLE, key: "rotation", defaultValue: 45 };

/** Which way the swirls' lines flow: along the card unless turned. */
const FLOW: PatternParam = { ...ROTATION, label: "Flow", defaultValue: 0 };

/** A different layout each value, for the patterns with chance in them. */
const VARIATION: PatternParam = {
    key: "seed",
    label: "Variation",
    unit: "",
    min: 1,
    max: 100,
    step: 1,
    defaultValue: 1,
};

const TILE_SHAPE: PatternParam = {
    key: "sides",
    label: "Shape",
    unit: "",
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 6,
    options: [
        { value: 6, label: "Hexagons" },
        { value: 4, label: "Squares" },
        { value: 3, label: "Triangles" },
    ],
};

const TILE_SIZE: PatternParam = {
    key: "size",
    label: "Size",
    unit: "mm",
    // Smaller, and a pen's line fills the tile.
    min: 1,
    max: 20,
    step: 0.1,
    defaultValue: 3,
};

const GEAR_SIZE: PatternParam = {
    key: "gearSize",
    label: "Gear size",
    unit: "mm",
    // Smaller, and the teeth are finer than a pen can draw.
    min: 5,
    max: 30,
    step: 0.5,
    defaultValue: 8,
};

/** Fewer teeth, each bigger; the small gears have about three quarters as many. */
const GEAR_TEETH_PARAM: PatternParam = {
    key: "teeth",
    label: "Teeth",
    unit: "",
    // Multiples of four, so each gear meshes with all four round it; fewer
    // than 12, and the small gears would be as large as the large ones.
    min: 12,
    max: 32,
    step: 4,
    defaultValue: GEAR_TEETH,
};

/** How far the teeth's sides lean in: square at 0°, pointed by 30°. */
const TOOTH_ANGLE: PatternParam = {
    key: "toothAngle",
    label: "Tooth angle",
    unit: "°",
    min: 0,
    max: 30,
    step: 1,
    defaultValue: GEAR_FLANK_DEGREES,
};

const SWIRL_SIZE: PatternParam = {
    key: "swirl",
    label: "Swirl size",
    unit: "mm",
    min: 3,
    max: 40,
    step: 0.5,
    defaultValue: 12,
};

const MUSIC_STYLE: PatternParam = {
    key: "style",
    label: "Style",
    unit: "",
    min: MUSIC_STAVES,
    max: MUSIC_SCATTERED,
    step: 1,
    defaultValue: MUSIC_STAVES,
    options: [
        { value: MUSIC_STAVES, label: "Staves" },
        { value: MUSIC_SCATTERED, label: "Scattered" },
    ],
};

/** A staff's height, line to line; scattered notes are drawn to the same scale. */
const STAFF_SIZE: PatternParam = {
    key: "staff",
    label: "Size",
    unit: "mm",
    // Below about 4 mm a 0.4 mm pen runs the lines together; a finer one goes smaller.
    min: 2,
    max: 15,
    step: 0.5,
    defaultValue: 6,
};

/** The clear space between one staff and the next, as a share of a staff's height. */
const STAFF_GAP: PatternParam = {
    key: "gap",
    label: "Staff gap",
    unit: "%",
    // Closer than a quarter of a staff, and the staves all but touch.
    min: 25,
    max: 300,
    step: 5,
    defaultValue: 150,
    onlyWhen: { key: "style", value: MUSIC_STAVES },
};

/** How much the staves rise and fall, or the scattered notes sway: 100% is a gentle slope, 200% a steep one. */
const WAVE: PatternParam = {
    key: "wave",
    label: "Wave",
    unit: "%",
    min: 0,
    max: 200,
    step: 5,
    defaultValue: 40,
};

const DENSITY: PatternParam = {
    key: "density",
    label: "Density",
    unit: "%",
    min: 10,
    max: 100,
    step: 5,
    defaultValue: 60,
};

/**
 * Regular polygons that tile the plane: hexagons `size` across their flats,
 * squares `size` on a side, or equilateral triangles `size` on a side. Squares
 * and triangles are lines right across - two sets, and three at 60° through
 * shared points - so the pen draws long strokes rather than each tile.
 */
export function tiling(rings: Point[][], sides: number, size: number, angleDegrees: number): Point[][] {
    if (!(size > 0)) return [];
    if (sides === 4) return [...hatch(rings, size, angleDegrees), ...hatch(rings, size, angleDegrees + 90)];
    if (sides === 3) {
        const height = (size * Math.sqrt(3)) / 2;
        return [0, 60, 120].flatMap((turn) => hatch(rings, height, angleDegrees + turn));
    }
    return honeycomb(rings, size, angleDegrees);
}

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
    {
        id: "outline",
        label: "Outline",
        description: "Echoes of the area's edge, working inwards",
        params: [SPACING],
        generate: (rings, p) => echoes(rings, p.spacing),
    },
    {
        id: "polygon",
        label: "Polygon",
        description: "Tiled hexagons, squares or triangles",
        params: [TILE_SHAPE, TILE_SIZE, ROTATION],
        generate: (rings, p) => tiling(rings, p.sides, p.size, p.rotation),
    },
    {
        id: "gears",
        label: "Gears",
        description: "Alternating interlocked gears of 2 sizes",
        params: [GEAR_SIZE, GEAR_TEETH_PARAM, TOOTH_ANGLE, ROTATION],
        generate: (rings, p) => gears(rings, p.gearSize, p.rotation, p.teeth, p.toothAngle),
    },
    {
        id: "swirls",
        label: "Swirls",
        description: "Starry Night swirls: flowing lines curling round whirlpools",
        params: [FLOW_SPACING, SWIRL_SIZE, FLOW, VARIATION],
        generate: (rings, p) => swirls(rings, p.spacing, p.swirl, p.rotation, p.seed),
    },
    {
        id: "pcb",
        label: "PCB",
        description: "Circuit board traces, pads and vias",
        params: [{ ...FLOW_SPACING, label: "Trace spacing" }, DENSITY, ROTATION, VARIATION],
        generate: (rings, p) => circuit(rings, p.spacing, p.density, p.rotation, p.seed),
    },
    {
        id: "music",
        label: "Music",
        description: "Flowing staves of notes, or notes scattered loose",
        params: [MUSIC_STYLE, STAFF_SIZE, STAFF_GAP, WAVE, { ...DENSITY, label: "Busyness" }, FLOW, VARIATION],
        generate: (rings, p) => music(rings, p.style, p.staff, p.gap, p.wave, p.density, p.rotation, p.seed),
    },
];

/** What a new area is filled with. */
export const DEFAULT_PATTERN = "hatch";

/**
 * How far inside an area's edge its fill stops, in mm: half the pen's line
 * keeps a solid fill's ink inside the edge rather than spreading past it.
 */
export const FILL_INSET = { min: 0, max: 2, step: 0.05 } as const;

/** An area's fill inset, kept in range; none if it has none. */
export function fillInset(area: AreaShape): number {
    const inset = area.inset;
    return typeof inset === "number" && Number.isFinite(inset) ? Math.min(FILL_INSET.max, Math.max(0, inset)) : 0;
}

export function getPattern(id: string): PatternDefinition | undefined {
    return PATTERNS.find((pattern) => pattern.id === id);
}

/**
 * A pattern's settings with anything missing or unreadable at its default,
 * and anything out of range - carried over from another pattern, say - brought
 * into it.
 */
export function paramsWithDefaults(
    pattern: PatternDefinition,
    params: Record<string, number>
): Record<string, number> {
    const result: Record<string, number> = {};
    for (const param of pattern.params) {
        const value = params[param.key];
        if (typeof value !== "number" || !Number.isFinite(value)) {
            result[param.key] = param.defaultValue;
        } else if (param.options) {
            result[param.key] = param.options.some((option) => option.value === value) ? value : param.defaultValue;
        } else {
            result[param.key] = Math.min(param.max, Math.max(param.min, value));
        }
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

interface Box {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

const boxes = new WeakMap<AreaShape, Box>();

/** An area's bounding box, worked out once for each version of it. */
function boxOf(area: AreaShape): Box {
    let box = boxes.get(area);
    if (!box) {
        box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (const ring of shapePaths(area)) {
            for (const p of ring) {
                box.minX = Math.min(box.minX, p.x);
                box.minY = Math.min(box.minY, p.y);
                box.maxX = Math.max(box.maxX, p.x);
                box.maxY = Math.max(box.maxY, p.y);
            }
        }
        boxes.set(area, box);
    }
    return box;
}

function boxesMeet(a: Box, b: Box): boolean {
    return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

const fills = new WeakMap<AreaShape, { covering: AreaShape[]; paths: Point[][] }>();

/**
 * The pen paths that fill an area: across the part of it on the card and
 * not under any of `above`, the areas on top of it - each area keeps to its
 * own part of the card - less its inset, all round that part's edge. Unknown
 * patterns fill nothing.
 *
 * Kept for each version of the area, and worked out again only when it, or
 * the areas over it, change.
 */
export function areaFillPaths(area: AreaShape, above: readonly AreaShape[] = []): Point[][] {
    const pattern = getPattern(area.fill.type);
    if (!pattern || pattern.id === "none") return [];

    const box = boxOf(area);
    const covering = above.filter((other) => other !== area && boxesMeet(box, boxOf(other)));
    const kept = fills.get(area);
    if (kept && kept.covering.length === covering.length && kept.covering.every((other, i) => other === covering[i])) {
        return kept.paths;
    }

    const region = visibleRegion(area, covering);
    const inset = fillInset(area);
    const rings = inset > 0 ? insetRegion(region, inset) : regionRings(region);
    const paths = rings.length === 0 ? [] : pattern.generate(rings, paramsWithDefaults(pattern, area.fill.params));
    fills.set(area, { covering, paths });
    return paths;
}

/**
 * The areas on top of each area, by its id: the visible areas after it in
 * the list, as the canvas draws them and the pen keeps them apart.
 */
export function areasAbove(shapes: readonly Shape[]): Map<string, AreaShape[]> {
    const areas = shapes.filter((shape): shape is AreaShape => shape.kind === "area" && !shape.hidden);
    return new Map(areas.map((area, i) => [area.id, areas.slice(i + 1)]));
}
