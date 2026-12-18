import { create } from "zustand";
import type { TracedText } from "../types/generated/TracedText";
import {
    cardToImageLength, findCardText, traceCardText, wordsOnCard, type ImageSize, type TextWord,
} from "../utils/cardArt/cardText";

/**
 * Card Art's text tracing, between finding the words on the card and tracing
 * them: the words found, which are selected, and the deletions so far.
 *
 * Kept apart from the shapes and their undo history - nothing here is part of
 * the project until it is traced into lines.
 */

export type TextReviewStatus = "finding" | "reviewing" | "tracing" | "failed";

/** A fine-to-medium ballpoint's line, in mm. */
export const DEFAULT_PEN_WIDTH = 0.4;
export const MIN_PEN_WIDTH = 0.05;
export const MAX_PEN_WIDTH = 2;
const PEN_WIDTH_KEY = "proxkit.cardArt.penWidth";

/**
 * How far a traced path may stray from a letter's centre line, in mm: an
 * eighth of a fine pen's line, too little to see once drawn, and enough to
 * smooth the pixels' steps out of the curves.
 */
export const DEFAULT_DEVIATION = 0.05;
export const MIN_DEVIATION = 0.005;
export const MAX_DEVIATION = 0.5;
const DEVIATION_KEY = "proxkit.cardArt.deviation";

/** A setting from the last session, if it is in range. */
function saved(key: string, min: number, max: number, fallback: number): number {
    try {
        const value = localStorage.getItem(key);
        const number = value === null ? NaN : Number(value);
        return number >= min && number <= max ? number : fallback;
    } catch {
        return fallback;
    }
}

/** Keeps a setting for next session, if it can. */
function keep(key: string, value: number): void {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // Not kept for next time, then; this session still has it.
    }
}

interface TextReviewState {
    /** Null when no text is being reviewed. */
    status: TextReviewStatus | null;
    /** The image the words were found in. */
    imagePath: string | null;
    size: ImageSize | null;
    words: TextWord[];
    selected: string[];
    /** Earlier word lists, oldest first, and undone ones, most recent first. */
    past: TextWord[][];
    future: TextWord[][];
    error: string | null;
    /**
     * The width of the pen's line, in mm. Kept between reviews and sessions:
     * it is the user's pen, not the card's.
     */
    penWidth: number;
    /**
     * How far a traced path may stray from a letter's centre line, in mm -
     * larger takes fewer anchors. Kept between reviews and sessions too.
     */
    deviation: number;

    /** Finds the words on the image, replacing any review under way. */
    start: (imagePath: string, bleed: number) => Promise<void>;
    /** Selects these words, adding to or toggling the selection if asked. */
    select: (ids: string[], mode?: "replace" | "add" | "toggle") => void;
    selectAll: () => void;
    deleteSelected: () => void;
    undo: () => void;
    redo: () => void;
    setPenWidth: (mm: number) => void;
    setDeviation: (mm: number) => void;
    /**
     * Traces the words left, on a card with `bleed` mm round it. Null if the
     * review ended or tracing failed.
     */
    trace: (bleed: number) => Promise<TracedText | null>;
    cancel: () => void;
}

const idle = {
    status: null,
    imagePath: null,
    size: null,
    words: [],
    selected: [],
    past: [],
    future: [],
    error: null,
};

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Counts each start, so a result arriving after another start or a cancel is dropped. */
let run = 0;

export const useTextReviewStore = create<TextReviewState>((set, get) => ({
    ...idle,
    penWidth: saved(PEN_WIDTH_KEY, MIN_PEN_WIDTH, MAX_PEN_WIDTH, DEFAULT_PEN_WIDTH),
    deviation: saved(DEVIATION_KEY, MIN_DEVIATION, MAX_DEVIATION, DEFAULT_DEVIATION),

    setPenWidth: (mm) => {
        const penWidth = Math.min(MAX_PEN_WIDTH, Math.max(MIN_PEN_WIDTH, mm));
        keep(PEN_WIDTH_KEY, penWidth);
        set({ penWidth });
    },

    setDeviation: (mm) => {
        const deviation = Math.min(MAX_DEVIATION, Math.max(MIN_DEVIATION, mm));
        keep(DEVIATION_KEY, deviation);
        set({ deviation });
    },

    start: async (imagePath, bleed) => {
        const mine = ++run;
        set({ ...idle, status: "finding", imagePath });
        try {
            const found = await findCardText(imagePath);
            if (mine !== run) return;
            set({
                status: "reviewing",
                size: { width: found.width, height: found.height },
                words: wordsOnCard(found, bleed),
            });
        } catch (error) {
            if (mine !== run) return;
            set({ status: "failed", error: message(error) });
        }
    },

    select: (ids, mode = "replace") => set((state) => {
        if (mode === "replace") return { selected: ids };
        const current = new Set(state.selected);
        for (const id of ids) {
            if (mode === "toggle" && current.has(id)) current.delete(id);
            else current.add(id);
        }
        return { selected: [...current] };
    }),

    selectAll: () => set((state) => ({ selected: state.words.map((word) => word.id) })),

    deleteSelected: () => set((state) => {
        if (state.selected.length === 0) return state;
        const gone = new Set(state.selected);
        return {
            words: state.words.filter((word) => !gone.has(word.id)),
            selected: [],
            past: [...state.past, state.words],
            future: [],
        };
    }),

    undo: () => set((state) => {
        const previous = state.past[state.past.length - 1];
        if (!previous) return state;
        return { words: previous, past: state.past.slice(0, -1), future: [state.words, ...state.future], selected: [] };
    }),

    redo: () => set((state) => {
        const [next, ...rest] = state.future;
        if (!next) return state;
        return { words: next, past: [...state.past, state.words], future: rest, selected: [] };
    }),

    trace: async (bleed) => {
        const { status, imagePath, size, words, penWidth, deviation } = get();
        if (status !== "reviewing" || !imagePath || !size || words.length === 0) return null;
        const mine = ++run;
        set({ status: "tracing", error: null });
        try {
            const traced = await traceCardText(
                imagePath,
                words,
                cardToImageLength(penWidth, size, bleed),
                cardToImageLength(deviation, size, bleed)
            );
            if (mine !== run) return null;
            if (traced.width !== size.width || traced.height !== size.height) {
                set({ status: "reviewing", error: "The card image changed since the text was found. Find it again." });
                return null;
            }
            set({ ...idle });
            return traced;
        } catch (error) {
            if (mine !== run) return null;
            set({ status: "reviewing", error: message(error) });
            return null;
        }
    },

    cancel: () => {
        run++;
        set({ ...idle });
    },
}));
