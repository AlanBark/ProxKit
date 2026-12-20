import { CARD_RING, sameRing } from "./card";
import { shapePaths, translateShape } from "./geometry";
import { defaultFill } from "./patterns";
import { anyOverlap, unionRings } from "./regions";
import type { AreaShape, LineShape, Point, Shape, Vertex } from "./types";

/** The next free "Area 3"-style name, so names stay unique as shapes come and go. */
export function nextShapeName(prefix: string, shapes: Shape[]): string {
    const numbered = new RegExp(`^${prefix} (\\d+)$`);
    let highest = 0;
    for (const shape of shapes) {
        const match = numbered.exec(shape.name);
        if (match) highest = Math.max(highest, Number(match[1]));
    }
    return `${prefix} ${highest + 1}`;
}

/** The next free "Text 3"-style group name, after any group or shape already named that way. */
export function nextGroupName(prefix: string, shapes: Shape[]): string {
    const numbered = new RegExp(`^${prefix} (\\d+)$`);
    let highest = 0;
    for (const shape of shapes) {
        for (const name of [shape.group, shape.name]) {
            const match = name ? numbered.exec(name) : null;
            if (match) highest = Math.max(highest, Number(match[1]));
        }
    }
    return `${prefix} ${highest + 1}`;
}

/**
 * Colours areas are shown in on the canvas, so each can be told from the
 * next - the tower from the background round it. The colour also picks the
 * DXF file an area is saved to, one per colour, so areas meant for one job on
 * the cutter - embossing, or ink - share a colour. None are near the lines'
 * pink or the yellow of a shape being drawn.
 */
export const AREA_COLOURS = ["#22d3ee", "#fb923c", "#a3e635", "#a78bfa", "#f87171", "#34d399", "#60a5fa"] as const;

/** What each area colour is called, as in the names of the DXF files. */
const COLOUR_NAMES: Record<string, string> = {
    "#22d3ee": "cyan",
    "#fb923c": "orange",
    "#a3e635": "lime",
    "#a78bfa": "violet",
    "#f87171": "red",
    "#34d399": "green",
    "#60a5fa": "blue",
};

/** The colour lines are shown in. */
export const LINE_COLOUR = "#f472b6";

/** A colour's name, or for one not in the list, its hex digits. */
export function colourName(colour: string): string {
    return COLOUR_NAMES[colour.toLowerCase()] ?? (colour.replace(/[^0-9a-z]/gi, "") || "areas");
}

/** The colour for a new area: the first not yet used, or the least used once all are. */
export function nextAreaColour(shapes: Shape[]): string {
    const counts = new Map<string, number>(AREA_COLOURS.map((colour) => [colour, 0]));
    for (const [, colour] of areaColours(shapes)) {
        if (counts.has(colour)) counts.set(colour, counts.get(colour)! + 1);
    }
    let best: string = AREA_COLOURS[0];
    for (const colour of AREA_COLOURS) if (counts.get(colour)! < counts.get(best)!) best = colour;
    return best;
}

/**
 * Each area's colour, by id: its own, or - for areas from before they had
 * one - taken in turn from those not otherwise in use.
 */
export function areaColours(shapes: Shape[]): Map<string, string> {
    const colours = new Map<string, string>();
    const areas = shapes.filter((shape): shape is AreaShape => shape.kind === "area");
    const taken = new Set(areas.map((area) => area.colour).filter((colour) => colour !== undefined));
    const spare = AREA_COLOURS.filter((colour) => !taken.has(colour));
    const pool = spare.length > 0 ? spare : [...AREA_COLOURS];
    let next = 0;
    for (const area of areas) colours.set(area.id, area.colour ?? pool[next++ % pool.length]);
    return colours;
}

/**
 * A new area covering everything on the card that `areas` do not - the
 * background round them, to fill with a pattern of its own.
 *
 * It is the card's outline with the areas inside it, filled even-odd, so
 * their insides are left out and any holes in them are back in. Where none
 * overlap, their rings are copied as they are, curves and all; making a
 * background of that background again gives back the areas' own rings, the
 * card's outline cancelling out. Where some overlap, what they cover between
 * them is worked out first, so the overlaps are left out too.
 *
 * It is a copy: editing the areas afterwards does not change it. Its outline
 * is not drawn - the card's edge needs no pen, and the areas draw their own.
 */
export function backgroundFor(areas: AreaShape[], shapes: Shape[]): AreaShape {
    const card = [...CARD_RING];
    let rings: Vertex[][];
    if (areas.length > 1 && anyOverlap(areas)) {
        rings = [card, ...unionRings(areas)];
    } else {
        const all = areas.flatMap((area) => area.rings);
        const withoutCard = all.filter((ring) => !sameRing(ring, card));
        // An odd number of card outlines among them leaves the card out once more.
        rings = (all.length - withoutCard.length) % 2 === 0 ? [card, ...withoutCard] : withoutCard;
    }
    return {
        id: crypto.randomUUID(),
        kind: "area",
        name: nextShapeName("Background", shapes),
        rings,
        fill: defaultFill(),
        outline: false,
        colour: nextAreaColour(shapes),
    };
}

export function createArea(ring: Vertex[], shapes: Shape[]): AreaShape {
    return {
        id: crypto.randomUUID(),
        kind: "area",
        name: nextShapeName("Area", shapes),
        rings: [ring],
        fill: defaultFill(),
        outline: false,
        colour: nextAreaColour(shapes),
    };
}

export function createLine(points: Vertex[], closed: boolean, shapes: Shape[]): LineShape {
    return {
        id: crypto.randomUUID(),
        kind: "line",
        name: nextShapeName("Line", shapes),
        points,
        closed,
    };
}

/** A name with any number at its end taken off - "Line 12" to "Line" - or, with nothing left, `fallback`. */
function namePrefix(name: string, fallback: string): string {
    return name.replace(/\s*\d+$/, "").trim() || fallback;
}

/**
 * Copies of `copied`, to add to `shapes`, moved by `offset`: new ids, and the
 * next free names in the same run - "Line 12" pastes as the next free "Line".
 * Shapes copied from a group go in a new group of their own, so hiding or
 * selecting it does not take in the originals. Copies are never hidden.
 */
export function pastedShapes(copied: Shape[], shapes: Shape[], offset: Point): Shape[] {
    const pasted: Shape[] = [];
    const groups = new Map<string, string>();
    for (const shape of copied) {
        const taken = [...shapes, ...pasted];
        const copy: Shape = {
            ...translateShape(shape, offset.x, offset.y),
            id: crypto.randomUUID(),
            name: nextShapeName(namePrefix(shape.name, shape.kind === "area" ? "Area" : "Line"), taken),
        };
        delete copy.hidden;
        if (shape.group) {
            let group = groups.get(shape.group);
            if (!group) {
                group = nextGroupName(namePrefix(shape.group, "Group"), taken);
                groups.set(shape.group, group);
            }
            copy.group = group;
        }
        pasted.push(copy);
    }
    return pasted;
}

/** The middle of the box round `shapes`; null for none. */
export function shapesCentre(shapes: Shape[]): Point | null {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const shape of shapes) {
        for (const path of shapePaths(shape)) {
            for (const p of path) {
                x0 = Math.min(x0, p.x);
                y0 = Math.min(y0, p.y);
                x1 = Math.max(x1, p.x);
                y1 = Math.max(y1, p.y);
            }
        }
    }
    return x0 <= x1 ? { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } : null;
}
