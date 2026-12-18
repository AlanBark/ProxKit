import { DXF_FOOTER, DXF_HEADER, MTG_CORNER_RADIUS, generateDxfRectangle } from "../pdf/dxfGenerator";
import { canLoop, shapePaths } from "./geometry";
import { areaFillPaths, areasAbove } from "./patterns";
import { MIN_AREA_POINTS, MIN_LINE_POINTS, type Point, type Shape } from "./types";

/**
 * The sketch file for one card: every visible shape as pen paths, in mm.
 *
 * The origin is the card's bottom-left corner. Where the card sits on the mat
 * is not decided yet, so the file describes the card alone and is positioned
 * in Studio - the card outline is there to line it up against.
 */

export const CARD_ART_LAYERS = {
    card: "CARD_OUTLINE",
    areaOutline: "AREA_OUTLINES",
    areaFill: "AREA_FILL",
    line: "LINES",
} as const;

export interface CardArtDxfInput {
    shapes: Shape[];
    cardWidth: number;
    cardHeight: number;
    /** Adds the card's own outline, for positioning the design over the card. */
    includeCardOutline: boolean;
    cornerRadius?: number;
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
    // part of the card, out from under the areas on top of it.
    const above = areasAbove(input.shapes);
    for (const shape of input.shapes) {
        if (shape.hidden || shape.kind !== "area") continue;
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
        if (shape.hidden || shape.kind !== "line") continue;
        const [path] = shapePaths(shape);
        if (!path || path.length < MIN_LINE_POINTS) continue;
        entities.push(polyline(path, shape.closed && canLoop(shape.points), CARD_ART_LAYERS.line, cardHeight));
    }

    return [DXF_HEADER, ...entities, DXF_FOOTER].join("\n");
}

/** Whether a DXF of these shapes would draw anything beyond the card outline. */
export function hasDrawableShapes(shapes: Shape[]): boolean {
    return shapes.some((shape) => !shape.hidden);
}
