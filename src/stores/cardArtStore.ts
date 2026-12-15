import { create } from "zustand";
import { CARD_DIMENSIONS, type ImageSource } from "../types/card";
import type { ProjectImageRef } from "../utils/project/format";
import type { Shape } from "../utils/cardArt/types";

/**
 * The card art being edited.
 *
 * Not persisted: a card art project lives in its own file, written by
 * useCardArtAutosave, exactly as a print-and-cut project does.
 */

/** "text" is reviewing the words found on the card - see textReviewStore. */
export type CardArtTool = "select" | "area" | "line" | "hole" | "pan" | "text";

/** Undo steps kept. Each is a reference to an immutable shape list, so they are cheap. */
const HISTORY_LIMIT = 200;

export interface CardArtDocument {
    image: ImageSource | null;
    missingImage: ProjectImageRef | null;
    bleed: number;
    includeCardOutline: boolean;
    shapes: Shape[];
}

interface CardArtState extends CardArtDocument {
    /** The file autosave writes to. Null until the project is named. */
    projectPath: string | null;
    selectedId: string | null;
    tool: CardArtTool;

    /** Earlier shape lists, oldest first. */
    past: Shape[][];
    /** Undone shape lists, most recently undone first. */
    future: Shape[][];
    /**
     * The shapes as they were when a continuous edit - a drag, a slider -
     * began. The whole edit becomes one undo step when it ends.
     */
    editStart: Shape[] | null;

    reset: () => void;
    load: (projectPath: string, document: CardArtDocument) => void;
    setProjectPath: (path: string | null) => void;
    setImage: (image: ImageSource | null) => void;
    setBleed: (bleed: number) => void;
    setIncludeCardOutline: (include: boolean) => void;
    select: (id: string | null) => void;
    setTool: (tool: CardArtTool) => void;

    /** Changes the shapes as one undo step. */
    commit: (update: (shapes: Shape[]) => Shape[]) => void;
    /** Changes the shapes as part of a continuous edit; see `editStart`. */
    preview: (update: (shapes: Shape[]) => Shape[]) => void;
    /** Ends a continuous edit, recording it as one undo step if it changed anything. */
    endPreview: () => void;
    undo: () => void;
    redo: () => void;
}

function emptyDocument(): CardArtDocument {
    return {
        image: null,
        missingImage: null,
        bleed: CARD_DIMENSIONS.standardBleed,
        includeCardOutline: true,
        shapes: [],
    };
}

function freshEditorState() {
    return {
        selectedId: null,
        tool: "select" as CardArtTool,
        past: [],
        future: [],
        editStart: null,
    };
}

function withStep(history: Shape[][], shapes: Shape[]): Shape[][] {
    return [...history, shapes].slice(-HISTORY_LIMIT);
}

/** Keeps the selection only if the shape still exists. */
function keepSelection(shapes: Shape[], id: string | null): string | null {
    return id && shapes.some((shape) => shape.id === id) ? id : null;
}

export const useCardArtStore = create<CardArtState>((set, get) => ({
    ...emptyDocument(),
    ...freshEditorState(),
    projectPath: null,

    reset: () => set({ ...emptyDocument(), ...freshEditorState(), projectPath: null }),

    load: (projectPath, document) => set({ ...document, ...freshEditorState(), projectPath }),

    setProjectPath: (path) => set({ projectPath: path }),
    // A new image replaces whatever could not be found.
    setImage: (image) => set({ image, missingImage: null }),
    setBleed: (bleed) => set({ bleed }),
    setIncludeCardOutline: (include) => set({ includeCardOutline: include }),
    select: (id) => set({ selectedId: id }),
    setTool: (tool) => set({ tool }),

    commit: (update) => {
        get().endPreview();
        set((state) => {
            const shapes = update(state.shapes);
            if (shapes === state.shapes) return state;
            return {
                shapes,
                past: withStep(state.past, state.shapes),
                future: [],
                selectedId: keepSelection(shapes, state.selectedId),
            };
        });
    },

    preview: (update) => set((state) => {
        const shapes = update(state.shapes);
        if (shapes === state.shapes) return state;
        return { shapes, editStart: state.editStart ?? state.shapes };
    }),

    endPreview: () => set((state) => {
        if (!state.editStart) return state;
        if (state.editStart === state.shapes) return { editStart: null };
        return { past: withStep(state.past, state.editStart), future: [], editStart: null };
    }),

    undo: () => {
        get().endPreview();
        set((state) => {
            const previous = state.past[state.past.length - 1];
            if (!previous) return state;
            return {
                shapes: previous,
                past: state.past.slice(0, -1),
                future: [state.shapes, ...state.future].slice(0, HISTORY_LIMIT),
                selectedId: keepSelection(previous, state.selectedId),
            };
        });
    },

    redo: () => {
        get().endPreview();
        set((state) => {
            const [next, ...rest] = state.future;
            if (!next) return state;
            return {
                shapes: next,
                past: withStep(state.past, state.shapes),
                future: rest,
                selectedId: keepSelection(next, state.selectedId),
            };
        });
    },
}));
