import { Channel, invoke } from "@tauri-apps/api/core";
import { CARD_DIMENSIONS } from "../../types/card";
import type { ModelDownload } from "../../types/generated/ModelDownload";
import type { ObjectModel } from "../../types/generated/ObjectModel";
import type { SelectionEdges } from "../../types/generated/SelectionEdges";
import type { SmartSelection } from "../../types/generated/SmartSelection";
import { cardToImageFraction, tracedVertices } from "./cardText";
import { MIN_AREA_POINTS, type Point, type Vertex } from "./types";

/**
 * Smart select: picking out part of the card image as an area, in the Rust
 * side's `segment` module.
 *
 * - Object select finds the object clicked, as Photoshop's Object Selection
 *   does, with Segment Anything: MobileSAM, quick on the processor, or SAM
 *   2.1 Large, far finer, on the graphics card. Each model is downloaded the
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

export type { ObjectModel };

/** What the controls say of each object select model. */
export const OBJECT_MODELS: Record<ObjectModel, { label: string; name: string; mb: number; note: string }> = {
    mobileSam: { label: "Fast", name: "MobileSAM", mb: 45, note: "Quick on any computer; rough on fine detail." },
    sam21Large: {
        label: "Detailed",
        name: "SAM 2.1 Large",
        mb: 910,
        note: "Follows fine detail closely. Quick on a graphics card, slow without one.",
    },
};

/** A piece of an object selection, on the card: the object at a click, added or cut out. */
export interface ObjectPieceOnCard {
    point: Point;
    subtract: boolean;
    /** Which of the masks a click could mean, from the smallest; null for the one the model rates best. */
    size: number | null;
}

/** A click of the wand, on the card: what it picks is added, or taken away. */
export interface WandClickOnCard {
    point: Point;
    subtract: boolean;
}

export function objectModelReady(model: ObjectModel): Promise<boolean> {
    return invoke<boolean>("object_model_ready", { model });
}

/** Downloads an object select model, calling `onProgress` with the fraction done. */
export function downloadObjectModel(model: ObjectModel, onProgress: (fraction: number) => void): Promise<void> {
    const channel = new Channel<ModelDownload>();
    channel.onmessage = ({ received, total }) => onProgress(total > 0 ? received / total : 0);
    return invoke<void>("download_object_model", { model, onProgress: channel });
}

/**
 * Loads `model` and reads the image at `path`, so the first click is quick.
 * Whether the model runs on the graphics card.
 */
export function prepareObjectSelect(model: ObjectModel, path: string): Promise<boolean> {
    return invoke<boolean>("prepare_object_select", { model, path });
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
    /** How far out to grow the selection first, in mm; none if not given. */
    grow?: number;
}

/** Edge settings as Rust takes them, in fractions of the image's width. */
function edgesFor(edges: EdgeSettings, bleed: number): SelectionEdges {
    return {
        deviation: widthFraction(edges.deviation, bleed),
        holes: edges.holes,
        grow: widthFraction(edges.grow ?? 0, bleed),
    };
}

/**
 * What `pieces` select, in turn, found by `model`: the object at each click,
 * added or cut out. The selection's `candidates` and `chosen` are the last
 * piece's. A `preview` - what a click would take, shown before it is made -
 * is kept apart in Rust from the pieces clicked.
 */
export function selectObject(
    model: ObjectModel,
    path: string,
    bleed: number,
    pieces: ObjectPieceOnCard[],
    edges: EdgeSettings,
    preview = false
): Promise<SmartSelection> {
    return invoke<SmartSelection>("select_object", {
        model,
        preview,
        path,
        pieces: pieces.map((piece) => ({
            point: cardToImageFraction(piece.point, bleed),
            subtract: piece.subtract,
            size: piece.size,
        })),
        edges: edgesFor(edges, bleed),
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
        edges: edgesFor(edges, bleed),
    });
}

/** A selection's rings on the card, leaving out any too small to be one. */
export function selectionRings(selection: SmartSelection, bleed: number): Vertex[][] {
    return selection.rings
        .map((ring) => tracedVertices(ring, selection, bleed))
        .filter((ring) => ring.length >= MIN_AREA_POINTS);
}
