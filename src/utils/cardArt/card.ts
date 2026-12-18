import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../pdf/dxfGenerator";
import { curvePath, makeVertex } from "./geometry";
import type { Point, Vertex } from "./types";

/**
 * The card itself: its outline as a path, and keeping the pen on it.
 */

/** How far along a quarter circle's tangent a cubic's handle reaches to follow it, in radii. */
const KAPPA = 0.5522847498;

/** Pieces of pen line shorter than this, in mm, are not worth drawing. */
const MIN_PIECE_MM = 0.05;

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
const cardPolygon = curvePath([...CARD_RING], true);

function cross(a: Point, b: Point): number {
    return a.x * b.y - a.y * b.x;
}

/**
 * The parts of `paths` inside the convex `polygon` - clipped segment by
 * segment by the Cyrus-Beck method, a path that leaves and comes back split
 * in two - leaving out scraps too short to draw.
 */
export function clipToConvex(paths: Point[][], polygon: Point[] = cardPolygon): Point[][] {
    // Which side of each edge is inside, whichever way round the polygon goes.
    let area = 0;
    for (let i = 0; i < polygon.length; i++) area += cross(polygon[i], polygon[(i + 1) % polygon.length]);
    const side = area >= 0 ? 1 : -1;

    const clipSegment = (p0: Point, p1: Point): [number, number] | null => {
        const d = { x: p1.x - p0.x, y: p1.y - p0.y };
        let enter = 0;
        let exit = 1;
        for (let i = 0; i < polygon.length; i++) {
            const a = polygon[i];
            const b = polygon[(i + 1) % polygon.length];
            const edge = { x: b.x - a.x, y: b.y - a.y };
            const start = side * cross(edge, { x: p0.x - a.x, y: p0.y - a.y });
            const rate = side * cross(edge, d);
            if (rate === 0) {
                if (start < 0) return null;
                continue;
            }
            const t = -start / rate;
            if (rate > 0) enter = Math.max(enter, t);
            else exit = Math.min(exit, t);
            if (enter > exit) return null;
        }
        return [enter, exit];
    };

    const at = (p0: Point, p1: Point, t: number): Point => ({ x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t });
    const out: Point[][] = [];
    const keep = (piece: Point[]) => {
        let length = 0;
        for (let i = 1; i < piece.length; i++) length += Math.hypot(piece[i].x - piece[i - 1].x, piece[i].y - piece[i - 1].y);
        if (length >= MIN_PIECE_MM) out.push(piece);
    };

    for (const path of paths) {
        let piece: Point[] = [];
        for (let i = 0; i + 1 < path.length; i++) {
            const [p0, p1] = [path[i], path[i + 1]];
            const kept = clipSegment(p0, p1);
            if (!kept) {
                if (piece.length > 0) keep(piece);
                piece = [];
                continue;
            }
            const [enter, exit] = kept;
            if (piece.length === 0 || enter > 0) {
                if (piece.length > 0) keep(piece);
                piece = [at(p0, p1, enter)];
            }
            piece.push(at(p0, p1, exit));
            if (exit < 1) {
                keep(piece);
                piece = [];
            }
        }
        if (piece.length > 1) keep(piece);
    }
    return out;
}
