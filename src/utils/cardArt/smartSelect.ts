import { Channel, invoke } from "@tauri-apps/api/core";
import { CARD_DIMENSIONS } from "../../types/card";
import type { ModelDownload } from "../../types/generated/ModelDownload";
import type { SmartSelection } from "../../types/generated/SmartSelection";
import { cardToImageFraction, tracedVertices } from "./cardText";
import { MIN_AREA_POINTS, type Point, type Vertex } from "./types";

/**
 * Smart select: picking out part of the card image as an area, in the Rust
 * side's `segment` module.
 *
 * - Object select finds the object clicked, as Photoshop's Object Selection
 *   does, with Segment Anything (MobileSAM). Its model is downloaded the
 *   first time it is used.
 * - The magic wand takes the colour clicked.
 *
 * As in Photoshop, each click finds a piece on its own, which is added to
 * the selection or cut out of it; Rust joins neighbouring pieces cleanly.
 * Asking for a single piece shows what a click there would take.
 *
 * Clicks go to Rust as fractions of the image's width and height, and come
 * back as edges in its pixels, placed here on the card as the editor
 * stretches the image over it.
 */

export type SmartSelectMode = "object" | "colour";

/** A piece of an object selection, on the card: the object at a click, or in a box; added, or cut out. */
export interface ObjectPieceOnCard {
    /** One point for a click, two corners for a box. */
    corners: Point[];
    subtract: boolean;
    /** Which of the masks a click could mean, from the smallest; null for the one the model rates best. */
    size: number | null;
}

/** A click of the wand, on the card: what it picks is added, or taken away. */
export interface WandClickOnCard {
    point: Point;
    subtract: boolean;
}

export function objectModelReady(): Promise<boolean> {
    return invoke<boolean>("object_model_ready");
}

/** Downloads object select's model, calling `onProgress` with the fraction done. */
export function downloadObjectModel(onProgress: (fraction: number) => void): Promise<void> {
    const channel = new Channel<ModelDownload>();
    channel.onmessage = ({ received, total }) => onProgress(total > 0 ? received / total : 0);
    return invoke<void>("download_object_model", { onProgress: channel });
}

/** Loads the model and reads the image at `path`, so the first click is quick. */
export function prepareObjectSelect(path: string): Promise<void> {
    return invoke<void>("prepare_object_select", { path });
}

/** A length on the card as a fraction of the image's width. */
function widthFraction(mm: number, bleed: number): number {
    return mm / (CARD_DIMENSIONS.width + 2 * bleed);
}

export interface EdgeSettings {
    /** How far edges may stray from the mask's, in mm. */
    deviation: number;
    /** Whether holes are kept, rather than filled in. */
    holes: boolean;
}

/**
 * What `pieces` select, in turn: the object at each click or in each box,
 * added or cut out. The selection's `candidates` and `chosen` are the last
 * piece's. A `preview` - what a click would take, shown before it is made -
 * is kept apart in Rust from the pieces clicked.
 */
export function selectObject(
    path: string,
    bleed: number,
    pieces: ObjectPieceOnCard[],
    edges: EdgeSettings,
    preview = false
): Promise<SmartSelection> {
    return invoke<SmartSelection>("select_object", {
        preview,
        path,
        pieces: pieces.map((piece) => ({
            corners: piece.corners.map((corner) => cardToImageFraction(corner, bleed)),
            subtract: piece.subtract,
            size: piece.size,
        })),
        deviation: widthFraction(edges.deviation, bleed),
        holes: edges.holes,
    });
}

/**
 * What the wand's `clicks` pick, in turn: colours within `tolerance` (out of
 * 255) of each clicked one, only where they touch it if `contiguous`.
 */
export function selectColour(
    path: string,
    bleed: number,
    clicks: WandClickOnCard[],
    tolerance: number,
    contiguous: boolean,
    edges: EdgeSettings
): Promise<SmartSelection> {
    return invoke<SmartSelection>("select_colour", {
        path,
        clicks: clicks.map((click) => ({ ...cardToImageFraction(click.point, bleed), subtract: click.subtract })),
        tolerance,
        contiguous,
        deviation: widthFraction(edges.deviation, bleed),
        holes: edges.holes,
    });
}

/** A selection's rings on the card, leaving out any too small to be one. */
export function selectionRings(selection: SmartSelection, bleed: number): Vertex[][] {
    return selection.rings
        .map((ring) => tracedVertices(ring, selection, bleed))
        .filter((ring) => ring.length >= MIN_AREA_POINTS);
}
