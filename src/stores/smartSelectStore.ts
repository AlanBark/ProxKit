import { create } from "zustand";
import type { SmartSelection } from "../types/generated/SmartSelection";
import {
    downloadObjectModel, objectModelReady, prepareObjectSelect, selectColour, selectObject, selectionRings,
    type ObjectModel, type ObjectPieceOnCard, type SmartSelectMode, type WandClickOnCard,
} from "../utils/cardArt/smartSelect";
import type { Point, Vertex } from "../utils/cardArt/types";
import { keepSetting, savedFlag, savedNumber } from "./savedSettings";

/**
 * Card Art's smart select tool: the pieces clicked so far and the selection
 * they make, until it is made into an area - and what a click under the
 * pointer would take, shown before it is made.
 *
 * As in Photoshop, each click is a piece of its own: a plain click starts
 * the selection again, Shift adds the piece and Alt cuts it out, and nothing
 * already selected changes except where the piece meets it.
 *
 * Kept apart from the shapes and their undo history, as the text tool's
 * review is - nothing here is part of the project until it is an area.
 */

/** Whether an object select model is here to use. */
export type ModelStatus = "checking" | "missing" | "downloading" | "ready";

/** The finer model: the one to use unless the user picks the quick one. */
export const DEFAULT_OBJECT_MODEL: ObjectModel = "sam21Large";

/** How a click changes the selection: starts it again, adds to it, or cuts from it. */
export type ClickKind = "new" | "add" | "subtract";

/** What a click under the pointer would take. */
export interface HoverPreview {
    point: Point;
    rings: Vertex[][];
    /** The masks a click there could mean, and which this is, from the smallest. */
    candidates: number;
    chosen: number;
}

/** Out of 255 in each channel, as Photoshop's wand has it. */
export const DEFAULT_TOLERANCE = 32;
export const MAX_TOLERANCE = 255;

/**
 * How far edges may stray from the mask's, in mm. Coarser than traced text:
 * object select's masks are only good to a tenth of a millimetre or two, and
 * following them closer just follows their ripples.
 */
export const DEFAULT_SELECT_DEVIATION = 0.15;
export const MIN_SELECT_DEVIATION = 0.01;
export const MAX_SELECT_DEVIATION = 1;

/**
 * How much further than the deviation a cut out of an area reaches past the
 * selection, in mm. The area's edge and the selection's each stray up to the
 * deviation from what they were traced from, so where both follow one edge
 * of the art they can lie that far apart - and a cut only to the selection's
 * edge would leave a thin strip of the area along it.
 */
export const CUT_MARGIN = 0.05;

const MODE_KEY = "proxkit.cardArt.smartSelect.mode";
const OBJECT_MODEL_KEY = "proxkit.cardArt.smartSelect.objectModel";
const TOLERANCE_KEY = "proxkit.cardArt.smartSelect.tolerance";
const CONTIGUOUS_KEY = "proxkit.cardArt.smartSelect.contiguous";
const DEVIATION_KEY = "proxkit.cardArt.smartSelect.deviation";
const FILL_HOLES_KEY = "proxkit.cardArt.smartSelect.fillHoles";

interface SmartSelectState {
    /** The card image being selected from, while the tool is on. */
    imagePath: string | null;
    bleed: number;
    mode: SmartSelectMode;
    /** Which model object select finds things with. */
    objectModel: ObjectModel;
    /** Each model's status: null until it has been checked. */
    models: Record<ObjectModel, ModelStatus | null>;
    /** The status of the model in use - `models[objectModel]`. */
    model: ModelStatus | null;
    /** How much of the model downloading has downloaded, from 0 to 1. */
    downloaded: number;
    /** Whether the model in use runs on the graphics card; null until it has read the card. */
    onGpu: boolean | null;
    /** The model reading the card - a few seconds the first time. */
    preparing: boolean;
    /** The selection being worked out. */
    busy: boolean;
    error: string | null;

    /** Object select's pieces, in the order they were clicked. */
    pieces: ObjectPieceOnCard[];
    /** The wand's clicks. */
    seeds: WandClickOnCard[];
    /**
     * Which of the masks a click could mean - from the smallest - to show and
     * take; null for the one the model rates best. It stays as set, for the
     * part, the object or the whole of whatever is pointed at next.
     */
    size: number | null;
    /** The masks the last piece could have meant, and which it took. */
    candidates: number;
    chosen: number;
    /** What a click under the pointer would take, if it is over the card - shown as `shownHover` says. */
    hover: HoverPreview | null;
    /** What a click would do, by the keys held now. */
    kind: ClickKind;

    /** Settings: the user's, kept between sessions. */
    tolerance: number;
    contiguous: boolean;
    deviation: number;
    fillHoles: boolean;

    /** The selection's edges on the card: each piece's outside, then its holes. */
    rings: Vertex[][];

    /** Turns the tool on for the image at `imagePath`, with `bleed` mm round the card. */
    open: (imagePath: string, bleed: number) => void;
    close: () => void;
    setMode: (mode: SmartSelectMode) => void;
    /** Finds things with `model` from now on, working the selection out again with it. */
    setObjectModel: (model: ObjectModel) => void;
    /** Downloads the model in use. */
    downloadModel: () => Promise<void>;
    /** Shows what a click at `point` would take; null when the pointer leaves. */
    hoverAt: (point: Point | null) => void;
    /** What a click would do now: Shift or Alt pressed or let go. */
    setKind: (kind: ClickKind) => void;
    click: (point: Point, kind: ClickKind) => void;
    /** Takes back the last piece. */
    undoClick: () => void;
    /** A smaller or larger reading of what is pointed at - or, with nothing pointed at, of the last piece. */
    pick: (step: -1 | 1) => void;
    /** Back to the size the model rates best. */
    autoSize: () => void;
    /** Drops the selection. */
    clear: () => void;
    /** The selection's rings, for an area, dropping the selection; null if there is none. */
    take: () => Vertex[][] | null;
    /**
     * The selection grown by `CUT_MARGIN` past the deviation, to cut out of
     * areas; null if there is none, or it changes before this is ready.
     */
    cutShape: () => Promise<Vertex[][] | null>;
    /**
     * What a click at `point` would select, grown as `cutShape` grows it - for
     * an Alt-click with nothing selected, which cuts it out of the area under
     * it; null if there is nothing there.
     */
    cutShapeAt: (point: Point) => Promise<Vertex[][] | null>;
    setTolerance: (value: number) => void;
    setContiguous: (value: boolean) => void;
    setDeviation: (mm: number) => void;
    setFillHoles: (value: boolean) => void;
}

const empty = {
    pieces: [],
    seeds: [],
    candidates: 0,
    chosen: 0,
    rings: [],
    busy: false,
    error: null,
};

/** Whether anything has been clicked to select. */
function started(state: SmartSelectState): boolean {
    return state.mode === "object" ? state.pieces.length > 0 : state.seeds.length > 0;
}

/**
 * The preview to show of what a click would take. Before anything is
 * selected, what a click starts - or with Alt, what it would cut out of the
 * area under it, which the canvas shows only where there is one; after, only
 * while Shift or Alt is held - what it would add or cut out - not a new
 * selection under the pointer all the while.
 */
export function shownHover(state: SmartSelectState): HoverPreview | null {
    return started(state) && state.kind === "new" ? null : state.hover;
}

/** Whether two places are one: a click where the pointer was last previewed. */
function samePlace(a: Point, b: Point): boolean {
    return Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function savedMode(): SmartSelectMode {
    try {
        return localStorage.getItem(MODE_KEY) === "colour" ? "colour" : "object";
    } catch {
        return "object";
    }
}

function savedObjectModel(): ObjectModel {
    try {
        const saved = localStorage.getItem(OBJECT_MODEL_KEY);
        return saved === "mobileSam" || saved === "sam21Large" ? saved : DEFAULT_OBJECT_MODEL;
    } catch {
        return DEFAULT_OBJECT_MODEL;
    }
}

/** Counts selection requests, so a result arriving after a newer one, or after the tool closed, is dropped. */
let run = 0;
/** The same for hover previews, which are asked for apart from the selection. */
let hoverRun = 0;
/** A hover preview being worked out, and the point to show next when it is. */
let hoverBusy = false;
let hoverWanted: Point | null = null;
/** The same for getting a model ready, which switching model starts again. */
let prepareRun = 0;

export const useSmartSelectStore = create<SmartSelectState>((set, get) => {
    const edges = () => ({ deviation: get().deviation, holes: !get().fillHoles });

    /** Sets `which` model's status - and the status in use, if it is the model in use. */
    const setStatus = (which: ObjectModel, status: ModelStatus) => {
        const models = { ...get().models, [which]: status };
        set(get().objectModel === which ? { models, model: status } : { models });
    };

    /** Works the selection out again from the pieces and settings. */
    const refresh = async () => {
        const mine = ++run;
        const state = get();
        const { imagePath, bleed, mode } = state;
        if (!imagePath || !started(state) || (mode === "object" && state.model !== "ready")) {
            set({ rings: [], candidates: 0, chosen: 0, busy: false });
            return;
        }
        set({ busy: true, error: null });
        try {
            const selection = mode === "object"
                ? await selectObject(state.objectModel, imagePath, bleed, state.pieces, edges())
                : await selectColour(imagePath, bleed, state.seeds, state.tolerance, state.contiguous, edges());
            if (mine !== run) return;
            set({
                busy: false,
                rings: selectionRings(selection, bleed),
                candidates: selection.candidates,
                chosen: selection.chosen,
            });
        } catch (error) {
            if (mine !== run) return;
            set({ busy: false, error: message(error) });
        }
    };

    /** Works out the preview for the latest point asked for, one at a time. */
    const pumpHover = async () => {
        if (hoverBusy || !hoverWanted) return;
        const point = hoverWanted;
        hoverWanted = null;
        const state = get();
        const { imagePath, bleed, mode } = state;
        if (!imagePath || (mode === "object" && state.model !== "ready")) return;
        hoverBusy = true;
        const mine = hoverRun;
        try {
            const preview: SmartSelection = mode === "object"
                ? await selectObject(state.objectModel, imagePath, bleed, [{ point, subtract: false, size: state.size }], edges(), true)
                : await selectColour(imagePath, bleed, [{ point, subtract: false }], state.tolerance, state.contiguous, edges());
            if (mine === hoverRun) {
                set({
                    hover: {
                        point,
                        rings: selectionRings(preview, bleed),
                        candidates: preview.candidates,
                        chosen: preview.chosen,
                    },
                });
            }
        } catch {
            // Only a preview: the click itself says what went wrong.
        } finally {
            hoverBusy = false;
            void pumpHover();
        }
    };

    /**
     * What `pieces` (object select) or `seeds` (the wand) select, grown by
     * `CUT_MARGIN` past the deviation to cut out of areas; null if the
     * selection changes before it is ready, or it fails.
     */
    const grownSelection = async (pieces: ObjectPieceOnCard[], seeds: WandClickOnCard[]): Promise<Vertex[][] | null> => {
        const state = get();
        const { imagePath, bleed, mode } = state;
        if (!imagePath || (mode === "object" && state.model !== "ready")) return null;
        const mine = run;
        const grown = { ...edges(), grow: state.deviation + CUT_MARGIN };
        try {
            const selection = mode === "object"
                ? await selectObject(state.objectModel, imagePath, bleed, pieces, grown)
                : await selectColour(imagePath, bleed, seeds, state.tolerance, state.contiguous, grown);
            if (mine !== run) return null;
            return selectionRings(selection, bleed);
        } catch (error) {
            if (mine === run) set({ error: message(error) });
            return null;
        }
    };

    /** Shows the preview again where it was, after a setting it depends on changes. */
    const rehover = () => {
        const { hover } = get();
        if (!hover) return;
        hoverWanted = hover.point;
        void pumpHover();
    };

    const dropHover = () => {
        hoverRun++;
        hoverWanted = null;
        set({ hover: null });
    };

    /** Has the model in use read the card, ready for clicks. */
    const prepare = async () => {
        const { imagePath, model, objectModel } = get();
        if (!imagePath || model !== "ready") return;
        const mine = ++prepareRun;
        set({ preparing: true, onGpu: null });
        try {
            const onGpu = await prepareObjectSelect(objectModel, imagePath);
            if (mine === prepareRun) set({ preparing: false, onGpu });
        } catch (error) {
            if (mine === prepareRun) set({ preparing: false, error: message(error) });
        }
    };

    /** Finds out whether the model in use is downloaded, and if so has it read the card. */
    const checkModel = async () => {
        const which = get().objectModel;
        setStatus(which, "checking");
        try {
            const ready = await objectModelReady(which);
            setStatus(which, ready ? "ready" : "missing");
            if (ready && get().objectModel === which && get().mode === "object") {
                void prepare();
                void refresh();
            }
        } catch (error) {
            setStatus(which, "missing");
            set({ error: message(error) });
        }
    };

    /** Adds a piece as a click of `kind` does; false if it means nothing. */
    const addPiece = (piece: ObjectPieceOnCard, kind: ClickKind): boolean => {
        const { pieces } = get();
        // Cutting out of nothing leaves nothing.
        if (kind === "subtract" && pieces.length === 0) return false;
        set({ pieces: kind === "new" ? [piece] : [...pieces, piece] });
        return true;
    };

    return {
        imagePath: null,
        bleed: 0,
        mode: savedMode(),
        objectModel: savedObjectModel(),
        models: { mobileSam: null, sam21Large: null },
        model: null,
        downloaded: 0,
        onGpu: null,
        preparing: false,
        ...empty,
        size: null,
        hover: null,
        kind: "new",
        tolerance: savedNumber(TOLERANCE_KEY, 0, MAX_TOLERANCE, DEFAULT_TOLERANCE),
        contiguous: savedFlag(CONTIGUOUS_KEY, true),
        deviation: savedNumber(DEVIATION_KEY, MIN_SELECT_DEVIATION, MAX_SELECT_DEVIATION, DEFAULT_SELECT_DEVIATION),
        fillHoles: savedFlag(FILL_HOLES_KEY, false),

        open: (imagePath, bleed) => {
            const state = get();
            if (state.imagePath === imagePath && state.bleed === bleed) return;
            run++;
            prepareRun++;
            dropHover();
            set({ ...empty, imagePath, bleed, preparing: false, onGpu: null });
            if (state.model === null || state.model === "checking") void checkModel();
            else if (state.mode === "object") void prepare();
        },

        close: () => {
            run++;
            prepareRun++;
            dropHover();
            set({ ...empty, imagePath: null, preparing: false, size: null });
        },

        setMode: (mode) => {
            if (mode === get().mode) return;
            run++;
            dropHover();
            keepSetting(MODE_KEY, mode);
            set({ ...empty, mode, size: null });
            if (mode === "object") void prepare();
        },

        setObjectModel: (objectModel) => {
            const state = get();
            if (objectModel === state.objectModel) return;
            keepSetting(OBJECT_MODEL_KEY, objectModel);
            run++;
            prepareRun++;
            dropHover();
            // The clicks stay, for the new model to find their objects again;
            // the size is the old model's reading of them.
            set({
                objectModel,
                model: state.models[objectModel],
                size: null,
                pieces: state.pieces.map((piece) => ({ ...piece, size: null })),
                onGpu: null,
                preparing: false,
                error: null,
            });
            if (!state.imagePath) return;
            const status = state.models[objectModel];
            if (status === null) void checkModel();
            else if (status === "ready" && state.mode === "object") void prepare();
            // Shows nothing until the model is here.
            void refresh();
        },

        downloadModel: async () => {
            const which = get().objectModel;
            // One download at a time.
            if (Object.values(get().models).includes("downloading")) return;
            setStatus(which, "downloading");
            set({ downloaded: 0, error: null });
            try {
                await downloadObjectModel(which, (fraction) => set({ downloaded: fraction }));
                setStatus(which, "ready");
                if (get().objectModel !== which) return;
                await prepare();
                await refresh();
            } catch (error) {
                setStatus(which, "missing");
                set({ error: message(error) });
            }
        },

        hoverAt: (point) => {
            if (!point) {
                dropHover();
                return;
            }
            hoverWanted = point;
            void pumpHover();
        },

        setKind: (kind) => {
            if (kind !== get().kind) set({ kind });
        },

        click: (point, kind) => {
            const state = get();
            if (state.mode === "object") {
                // Takes what the preview showed - the size it was at - if it
                // was for this place; a preview still catching up was not.
                const previewed = state.hover && samePlace(state.hover.point, point) ? state.hover.chosen : null;
                const size = state.size ?? previewed;
                if (!addPiece({ point, subtract: kind === "subtract", size }, kind)) return;
            } else {
                if (kind === "subtract" && state.seeds.length === 0) return;
                const seed = { point, subtract: kind === "subtract" };
                set({ seeds: kind === "new" ? [seed] : [...state.seeds, seed] });
            }
            void refresh();
        },

        undoClick: () => {
            const state = get();
            if (state.mode === "object") {
                if (state.pieces.length === 0) return;
                set({ pieces: state.pieces.slice(0, -1) });
            } else {
                if (state.seeds.length === 0) return;
                set({ seeds: state.seeds.slice(0, -1) });
            }
            void refresh();
        },

        pick: (step) => {
            const state = get();
            if (state.mode !== "object") return;
            const hover = shownHover(state);
            if (hover) {
                if (hover.candidates < 2) return;
                const size = Math.min(hover.candidates - 1, Math.max(0, hover.chosen + step));
                if (size === hover.chosen) return;
                set({ size });
                rehover();
                return;
            }
            // Nothing pointed at: the last piece clicked.
            const last = state.pieces[state.pieces.length - 1];
            if (!last || state.candidates < 2) return;
            const size = Math.min(state.candidates - 1, Math.max(0, state.chosen + step));
            if (size === state.chosen) return;
            set({ size, pieces: [...state.pieces.slice(0, -1), { ...last, size }] });
            void refresh();
        },

        autoSize: () => {
            if (get().size === null) return;
            set({ size: null });
            rehover();
        },

        clear: () => {
            run++;
            set({ ...empty });
        },

        take: () => {
            const { rings } = get();
            if (rings.length === 0) return null;
            run++;
            set({ ...empty });
            return rings;
        },

        cutShape: async () => {
            const state = get();
            if (state.rings.length === 0) return null;
            return grownSelection(state.pieces, state.seeds);
        },

        cutShapeAt: async (point) => {
            const state = get();
            const previewed = state.hover && samePlace(state.hover.point, point) ? state.hover.chosen : null;
            const rings = await grownSelection(
                [{ point, subtract: false, size: state.size ?? previewed }],
                [{ point, subtract: false }]
            );
            return rings && rings.length > 0 ? rings : null;
        },

        setTolerance: (value) => {
            const tolerance = Math.round(Math.min(MAX_TOLERANCE, Math.max(0, value)));
            keepSetting(TOLERANCE_KEY, tolerance);
            set({ tolerance });
            if (get().mode === "colour") {
                void refresh();
                rehover();
            }
        },

        setContiguous: (contiguous) => {
            keepSetting(CONTIGUOUS_KEY, contiguous);
            set({ contiguous });
            if (get().mode === "colour") {
                void refresh();
                rehover();
            }
        },

        setDeviation: (mm) => {
            const deviation = Math.min(MAX_SELECT_DEVIATION, Math.max(MIN_SELECT_DEVIATION, mm));
            keepSetting(DEVIATION_KEY, deviation);
            set({ deviation });
            void refresh();
            rehover();
        },

        setFillHoles: (fillHoles) => {
            keepSetting(FILL_HOLES_KEY, fillHoles);
            set({ fillHoles });
            void refresh();
            rehover();
        },
    };
});
