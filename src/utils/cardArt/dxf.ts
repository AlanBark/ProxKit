import { DXF_FOOTER, DXF_HEADER, MTG_CORNER_RADIUS, generateDxfRectangle } from "../pdf/dxfGenerator";
import { canLoop, shapePaths } from "./geometry";
import { areaFillPaths, areasAbove } from "./patterns";
import { LINE_COLOUR, areaColours, colourName } from "./shapes";
import { MIN_AREA_POINTS, MIN_LINE_POINTS, type Point, type Shape } from "./types";

/**
 * The sketch files for one card: the visible shapes as pen paths, in mm.
 *
 * The origin is the card's bottom-left corner. Where the card sits on the mat
 * is not decided yet, so the file describes the card alone and is positioned
 * in Studio - the card outline is there to line it up against.
 *
 * A card's sketch is several jobs on the cutter, each with its own tool -
 * embossing a pattern, inking the lettering, inking a flat fill - and Studio
 * runs a file as one job. So the sketch is split into files: one for each
 * colour of area, and one for all the lines.
 */

export const CARD_ART_LAYERS = {
    card: "CARD_OUTLINE",
    areaOutline: "AREA_OUTLINES",
    areaFill: "AREA_FILL",
    line: "LINES",
} as const;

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
 */
function polyline(points: Point[], closed: boolean, layer: string, cardHeight: number): string {
    const lines = ["0", "LWPOLYLINE", "8", layer, "90", String(points.length), "70", closed ? "1" : "0"];
    for (const p of points) {
        lines.push("10", formatMm(p.x), "20", formatMm(cardHeight - p.y));
    }
    return lines.join("\n");
}

export function generateCardArtDxf(input: CardArtDxfInput): string {
    const { cardWidth, cardHeight } = input;
    const only = input.only ? new Set(input.only) : null;
    const drawn = (shape: Shape) => !shape.hidden && (!only || only.has(shape.id));
    const entities: string[] = [];

    if (input.includeCardOutline) {
        // Symmetric about both axes, so it needs no flip.
        entities.push(generateDxfRectangle(
            { x: 0, y: 0, width: cardWidth, height: cardHeight },
            CARD_ART_LAYERS.card,
            input.cornerRadius ?? MTG_CORNER_RADIUS
        ));
    }

    // Areas before lines, matching the canvas: fill first, then its outline,
    // so the pen finishes each area on a clean edge. Each fills only its own
    // part of the card, out from under the areas on top of it - whether or
    // not they are in this file.
    const above = areasAbove(input.shapes);
    for (const shape of input.shapes) {
        if (!drawn(shape) || shape.kind !== "area") continue;
        for (const path of areaFillPaths(shape, above.get(shape.id))) {
            entities.push(polyline(path, false, CARD_ART_LAYERS.areaFill, cardHeight));
        }
        if (shape.outline) {
            for (const ring of shapePaths(shape)) {
                if (ring.length < MIN_AREA_POINTS) continue;
                entities.push(polyline(ring, true, CARD_ART_LAYERS.areaOutline, cardHeight));
            }
        }
    }

    for (const shape of input.shapes) {
        if (!drawn(shape) || shape.kind !== "line") continue;
        const [path] = shapePaths(shape);
        if (!path || path.length < MIN_LINE_POINTS) continue;
        entities.push(polyline(path, shape.closed && canLoop(shape.points), CARD_ART_LAYERS.line, cardHeight));
    }

    return [DXF_HEADER, ...entities, DXF_FOOTER].join("\n");
}
