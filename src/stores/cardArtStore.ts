import { create } from "zustand";
import { CARD_DIMENSIONS, type ImageSource } from "../types/card";
import type { ProjectImageRef } from "../utils/project/format";
import { backgroundFor } from "../utils/cardArt/shapes";
import type { AreaShape, Shape } from "../utils/cardArt/types";

/**
 * The card art being edited.
 *
 * Not persisted: a card art project lives in its own file, written by
 * useCardArtAutosave, exactly as a print-and-cut project does.
 */

/** "text" is reviewing the words found on the card - see textReviewStore. */
export type CardArtTool = "select" | "area" | "line" | "hole" | "pan" | "text" | "smart" | "marquee";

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
    /** The selected shapes - clicked, Shift-clicked or boxed in. */
    selectedIds: string[];
    /**
     * The selected shape when exactly one is: what its settings, its point
     * handles and the hole tool work on.
     */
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
    /** Selects just this shape, or none. */
    select: (id: string | null) => void;
    /** Selects these shapes, adding to or toggling the selection if asked. */
    selectShapes: (ids: string[], mode?: "replace" | "add" | "toggle") => void;
    setTool: (tool: CardArtTool) => void;

    /** Changes the shapes as one undo step. */
    commit: (update: (shapes: Shape[]) => Shape[]) => void;
    /** Changes the shapes as part of a continuous edit; see `editStart`. */
    preview: (update: (shapes: Shape[]) => Shape[]) => void;
    /** Ends a continuous edit, recording it as one undo step if it changed anything. */
    endPreview: () => void;
    /**
     * Adds a new area of everything on the card outside the selected areas -
     * the background round them, to fill with a pattern of its own - drawn
     * under them, and selects it. Lines in the selection have no inside to
     * leave out.
     */
    createBackground: () => void;
    /**
     * Moves the selected shapes to the top or the bottom of the stack, in the
     * order they were. An area on top keeps any overlap with those under it.
     */
    arrange: (where: "front" | "back") => void;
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

/** The selection as stored: the shapes, and the one shape when it is one. */
function selection(ids: string[]): { selectedIds: string[]; selectedId: string | null } {
    return { selectedIds: ids, selectedId: ids.length === 1 ? ids[0] : null };
}

function freshEditorState() {
    return {
        ...selection([]),
        tool: "select" as CardArtTool,
        past: [],
        future: [],
        editStart: null,
    };
}

function withStep(history: Shape[][], shapes: Shape[]): Shape[][] {
    return [...history, shapes].slice(-HISTORY_LIMIT);
}

/** Keeps the selected shapes that still exist. */
function keepSelection(shapes: Shape[], ids: string[]) {
    if (ids.length === 0) return selection(ids);
    const present = new Set(shapes.map((shape) => shape.id));
    return selection(ids.filter((id) => present.has(id)));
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
    select: (id) => set(selection(id ? [id] : [])),
    selectShapes: (ids, mode = "replace") => set((state) => {
        if (mode === "replace") return selection(ids);
        const chosen = new Set(state.selectedIds);
        for (const id of ids) {
            if (mode === "toggle" && chosen.has(id)) chosen.delete(id);
            else chosen.add(id);
        }
        return selection([...chosen]);
    }),
    setTool: (tool) => set({ tool }),

    createBackground: () => {
        const { shapes, selectedIds } = get();
        const chosen = new Set(selectedIds);
        const areas = shapes.filter((shape): shape is AreaShape => shape.kind === "area" && chosen.has(shape.id));
        if (areas.length === 0) return;
        const background = backgroundFor(areas, shapes);
        get().commit((list) => {
            const at = Math.max(0, list.findIndex((shape) => chosen.has(shape.id)));
            return [...list.slice(0, at), background, ...list.slice(at)];
        });
        get().select(background.id);
    },

    arrange: (where) => {
        const chosen = new Set(get().selectedIds);
        if (chosen.size === 0) return;
        get().commit((list) => {
            const moving = list.filter((shape) => chosen.has(shape.id));
            const staying = list.filter((shape) => !chosen.has(shape.id));
            const next = where === "front" ? [...staying, ...moving] : [...moving, ...staying];
            return next.every((shape, i) => shape === list[i]) ? list : next;
        });
    },

    commit: (update) => {
        get().endPreview();
        set((state) => {
            const shapes = update(state.shapes);
            if (shapes === state.shapes) return state;
            return {
                shapes,
                past: withStep(state.past, state.shapes),
                future: [],
                ...keepSelection(shapes, state.selectedIds),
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
                ...keepSelection(previous, state.selectedIds),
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
                ...keepSelection(next, state.selectedIds),
            };
        });
    },
}));
