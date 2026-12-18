import { DXF_FOOTER, DXF_HEADER, MTG_CORNER_RADIUS, generateDxfRectangle } from "../pdf/dxfGenerator";
import { canLoop, shapePaths } from "./geometry";
import { areaFillPaths, areasAbove } from "./patterns";
import { keepOnCard } from "./regions";
import { AREA_COLOURS, LINE_COLOUR, areaColours, colourName } from "./shapes";
import { MIN_AREA_POINTS, MIN_LINE_POINTS, type Point, type Shape } from "./types";

/**
 * The sketch files for one card: the visible shapes as pen paths, in mm.
 *
 * The origin is the card's bottom-left corner. Where the card sits on the mat
 * is not decided yet, so the file describes the card alone and is positioned
 * in Studio.
 *
 * A card's sketch is several jobs on the cutter, each with its own tool -
 * embossing a pattern, inking the lettering, inking a flat fill - and Studio
 * runs a file as one job. So the sketch is split into files: one for each
 * colour of area, and one for all the lines.
 *
 * Every file is the card's size, so centring them on one another in Studio
 * lines them up: the pen never leaves the card, and the card's outline - or,
 * without it, a dot just off two of its corners - marks out its box.
 */

export const CARD_ART_LAYERS = {
    card: "CARD_OUTLINE",
    corners: "CORNER_MARKS",
    areaOutline: "AREA_OUTLINES",
    areaFill: "AREA_FILL",
    line: "LINES",
} as const;

/**
 * The DXF colour each canvas colour is written in: the nearest of AutoCAD's
 * Color Index, the numbered colours every DXF reader knows. Studio shows a
 * file's lines in it, and its Send panel can sort lines by colour.
 */
const DXF_COLOURS = new Map<string, number>([
    [AREA_COLOURS[0], 4], // cyan
    [AREA_COLOURS[1], 30], // orange
    [AREA_COLOURS[2], 70], // lime
    [AREA_COLOURS[3], 190], // violet
    [AREA_COLOURS[4], 1], // red
    [AREA_COLOURS[5], 110], // green
    [AREA_COLOURS[6], 150], // blue
    [LINE_COLOUR, 6], // magenta, for the lines' pink
]);

/** The DXF colour for a canvas colour, or the reader's default for one not listed. */
export function dxfColour(colour: string | undefined): number | undefined {
    return colour === undefined ? undefined : DXF_COLOURS.get(colour.toLowerCase());
}

/**
 * How far each corner mark reaches in from the corner of the card's box,
 * along both edges, in mm. The rounded corner is a millimetre further in
 * still, so the mark is drawn just off the card.
 */
const CORNER_MARK_MM = 0.2;

/** One file of the sketch: the areas of one colour, or every line. */
export interface DxfPart {
    kind: "areas" | "lines";
    /** What the file holds, for its name: the colour's name, or "lines". */
    name: string;
    /** The colour its shapes are shown in on the canvas. */
    colour: string;
    /** The shapes it draws, by id. */
    ids: string[];
}

export interface CardArtDxfInput {
    /** Every shape on the card: those not drawn still cover the areas under them. */
    shapes: Shape[];
    /** The shapes to draw, by id. All of them if left out. */
    only?: readonly string[];
    cardWidth: number;
    cardHeight: number;
    /** Adds the card's own outline, for positioning the design over the card. */
    includeCardOutline: boolean;
    cornerRadius?: number;
}

/**
 * The files the sketch is saved as: an area's colour picks its file, and the
 * lines - usually lettering - always have one of their own. Areas come in the
 * order their colour first appears in the stack, then the lines. A shape that
 * draws nothing makes no file.
 */
export function dxfParts(shapes: Shape[]): DxfPart[] {
    const colours = areaColours(shapes);
    const byColour = new Map<string, DxfPart>();
    const lines: DxfPart = { kind: "lines", name: "lines", colour: LINE_COLOUR, ids: [] };

    for (const shape of shapes) {
        if (shape.hidden) continue;
        if (shape.kind === "line") {
            if (shape.points.length >= MIN_LINE_POINTS) lines.ids.push(shape.id);
            continue;
        }
        if (shape.fill.type === "none" && !shape.outline) continue;
        const colour = colours.get(shape.id)!;
        let part = byColour.get(colour);
        if (!part) {
            part = { kind: "areas", name: colourName(colour), colour, ids: [] };
            byColour.set(colour, part);
        }
        part.ids.push(shape.id);
    }
    return [...byColour.values(), ...(lines.ids.length > 0 ? [lines] : [])];
}

/** The file a part is saved to, next to the others from the same card. */
export function dxfFileName(base: string, part: DxfPart): string {
    return `${base} - ${part.name}.dxf`;
}

/** Fixed to the micron, without the "-0.000" a tiny negative would print. */
function formatMm(value: number): string {
    return (Math.abs(value) < 0.0005 ? 0 : value).toFixed(3);
}

/**
 * One path as an LWPOLYLINE.
 *
 * Card y runs down from the top edge and DXF y runs up from the bottom, so y
 * is flipped here and nowhere else. Without it the design comes out upside
 * down - and mirrored, which for text is the giveaway.
 *
 * `colour` is a DXF colour number; without one the reader's default is used.
 */
function polyline(points: Point[], closed: boolean, layer: string, cardHeight: number, colour?: number): string {
    const lines = ["0", "LWPOLYLINE", "8", layer];
    if (colour !== undefined) lines.push("62", String(colour));
    lines.push("90", String(points.length), "70", closed ? "1" : "0");
    for (const p of points) {
        lines.push("10", formatMm(p.x), "20", formatMm(cardHeight - p.y));
    }
    return lines.join("\n");
}

/**
 * A dot just off two opposite corners of the card - the bottom-left and the
 * top-right - so the file's extent is the card's box even when its drawing
 * covers less of it. Each runs in from the box's corner towards the card,
 * stopping short of the rounded corner.
 */
function cornerMarks(cardWidth: number, cardHeight: number): string[] {
    const m = CORNER_MARK_MM;
    return [
        [{ x: 0, y: cardHeight }, { x: m, y: cardHeight - m }],
        [{ x: cardWidth, y: 0 }, { x: cardWidth - m, y: m }],
    ].map((mark) => polyline(mark, false, CARD_ART_LAYERS.corners, cardHeight));
}

export function generateCardArtDxf(input: CardArtDxfInput): string {
    const { cardWidth, cardHeight } = input;
    const only = input.only ? new Set(input.only) : null;
    const drawn = (shape: Shape) => !shape.hidden && (!only || only.has(shape.id));
    const colours = areaColours(input.shapes);
    const entities: string[] = [];

    if (input.includeCardOutline) {
        // Symmetric about both axes, so it needs no flip.
        entities.push(generateDxfRectangle(
            { x: 0, y: 0, width: cardWidth, height: cardHeight },
            CARD_ART_LAYERS.card,
            input.cornerRadius ?? MTG_CORNER_RADIUS
        ));
    } else {
        entities.push(...cornerMarks(cardWidth, cardHeight));
    }

    // Areas before lines, matching the canvas: fill first, then its outline,
    // so the pen finishes each area on a clean edge. Each fills only its own
    // part of the card, out from under the areas on top of it - whether or
    // not they are in this file.
    const above = areasAbove(input.shapes);
    for (const shape of input.shapes) {
        if (!drawn(shape) || shape.kind !== "area") continue;
        const colour = dxfColour(colours.get(shape.id));
        for (const path of areaFillPaths(shape, above.get(shape.id))) {
            entities.push(polyline(path, false, CARD_ART_LAYERS.areaFill, cardHeight, colour));
        }
        if (shape.outline) {
            for (const ring of shapePaths(shape)) {
                if (ring.length < MIN_AREA_POINTS) continue;
                for (const piece of keepOnCard(ring, true)) {
                    entities.push(polyline(piece.points, piece.closed, CARD_ART_LAYERS.areaOutline, cardHeight, colour));
                }
            }
        }
    }

    const lineColour = dxfColour(LINE_COLOUR);
    for (const shape of input.shapes) {
        if (!drawn(shape) || shape.kind !== "line") continue;
        const [path] = shapePaths(shape);
        if (!path || path.length < MIN_LINE_POINTS) continue;
        for (const piece of keepOnCard(path, shape.closed && canLoop(shape.points))) {
            entities.push(polyline(piece.points, piece.closed, CARD_ART_LAYERS.line, cardHeight, lineColour));
        }
    }

    return [DXF_HEADER, ...entities, DXF_FOOTER].join("\n");
}
