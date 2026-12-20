import { create } from "zustand";
import { boxRings, type RegionBox } from "../utils/cardArt/regions";
import type { Point, Vertex } from "../utils/cardArt/types";
import type { ClickKind } from "./smartSelectStore";

/**
 * Card Art's marquee: a region of the card picked out with boxes, as
 * Photoshop's rectangular marquee does - to cut out of the areas under it, or
 * to make an area of. A plain drag starts the region again, Shift adds a box
 * and Alt takes one away.
 *
 * Kept apart from the shapes and their undo history, as smart select's
 * selection is - nothing here is part of the project until it is used.
 */
interface MarqueeState {
    /** The boxes, in the order they were dragged. */
    boxes: RegionBox[];
    /** The region they make: each piece's outside, then its holes. */
    rings: Vertex[][];
    /** A box dragged between `a` and `b`, doing what `kind` says. */
    drag: (a: Point, b: Point, kind: ClickKind) => void;
    /** Takes back the last box. */
    undoBox: () => void;
    clear: () => void;
    /** The region's rings, dropping the region; null if there is none. */
    take: () => Vertex[][] | null;
}

function region(boxes: RegionBox[]) {
    return { boxes, rings: boxRings(boxes) };
}

export const useMarqueeStore = create<MarqueeState>((set, get) => ({
    boxes: [],
    rings: [],

    drag: (a, b, kind) => {
        const { boxes } = get();
        // Taking away from nothing leaves nothing.
        if (kind === "subtract" && boxes.length === 0) return;
        const box = { a, b, subtract: kind === "subtract" };
        set(region(kind === "new" ? [box] : [...boxes, box]));
    },

    undoBox: () => {
        const { boxes } = get();
        if (boxes.length > 0) set(region(boxes.slice(0, -1)));
    },

    clear: () => set(region([])),

    take: () => {
        const { rings } = get();
        if (rings.length === 0) return null;
        set(region([]));
        return rings;
    },
}));
