import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../pdf/dxfGenerator";
import { curvePath, makeVertex } from "./geometry";
import type { Point, Vertex } from "./types";

/**
 * The card itself: its outline as a path, and as a polygon to keep the pen on it.
 */

/** How far along a quarter circle's tangent a cubic's handle reaches to follow it, in radii. */
const KAPPA = 0.5522847498;

/**
 * The card's outline, round its rounded corners, as a ring of anchors -
 * straight along each edge, each corner a quarter circle.
 */
export function cardRing(
    width = CARD_DIMENSIONS.width,
    height = CARD_DIMENSIONS.height,
    radius = MTG_CORNER_RADIUS
): Vertex[] {
    const r = radius;
    const k = KAPPA * r;
    // Clockwise on the card from the top edge's left end; each corner's two
    // anchors carry the handles that bend it, the edges between them straight.
    return [
        makeVertex({ x: r, y: 0 }, { handleIn: { x: -k, y: 0 }, smooth: true }),
        makeVertex({ x: width - r, y: 0 }, { handleOut: { x: k, y: 0 }, smooth: true }),
        makeVertex({ x: width, y: r }, { handleIn: { x: 0, y: -k }, smooth: true }),
        makeVertex({ x: width, y: height - r }, { handleOut: { x: 0, y: k }, smooth: true }),
        makeVertex({ x: width - r, y: height }, { handleIn: { x: k, y: 0 }, smooth: true }),
        makeVertex({ x: r, y: height }, { handleOut: { x: -k, y: 0 }, smooth: true }),
        makeVertex({ x: 0, y: height - r }, { handleIn: { x: 0, y: k }, smooth: true }),
        makeVertex({ x: 0, y: r }, { handleOut: { x: 0, y: -k }, smooth: true }),
    ];
}

/** The card's own outline. */
export const CARD_RING: readonly Vertex[] = cardRing();

/** Whether two rings are the same points, handles and all. */
export function sameRing(a: readonly Vertex[], b: readonly Vertex[]): boolean {
    return a.length === b.length && a.every((v, i) => JSON.stringify(v) === JSON.stringify(b[i]));
}

/** The card's outline as a polygon, for keeping pen lines on it. */
export const CARD_POLYGON: readonly Point[] = curvePath([...CARD_RING], true);
