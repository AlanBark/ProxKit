// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SmartSelection } from "../types/generated/SmartSelection";
import { useSmartSelectStore } from "./smartSelectStore";

const invoke = vi.hoisted(() => vi.fn());
const channels = vi.hoisted(() => [] as { onmessage: (message: unknown) => void }[]);
vi.mock("@tauri-apps/api/core", () => ({
    invoke,
    Channel: class {
        onmessage: (message: unknown) => void = () => {};
        constructor() {
            channels.push(this);
        }
    },
}));

const smart = () => useSmartSelectStore.getState();
const PATH = "C:/cards/card.png";
/** A card with 3 mm bleed: 69 x 94 mm of image, 690 x 940 pixels. */
const BLEED = 3;

/** A square from (100, 100) to (200, 200) in image pixels: 7 to 17 mm on the card. */
const SQUARE: SmartSelection = {
    width: 690,
    height: 940,
    rings: [[
        { x: 100, y: 100, handleIn: null, handleOut: null, smooth: false },
        { x: 200, y: 100, handleIn: null, handleOut: null, smooth: false },
        { x: 200, y: 200, handleIn: null, handleOut: null, smooth: false },
        { x: 100, y: 200, handleIn: null, handleOut: null, smooth: false },
    ]],
    candidates: 3,
    chosen: 1,
};

/** Answers each command as a running app would, with the model downloaded or not. */
function backend({ ready = true, selection = SQUARE }: { ready?: boolean; selection?: SmartSelection } = {}) {
    invoke.mockImplementation(async (command: string) => {
        switch (command) {
            case "object_model_ready": return ready;
            case "prepare_object_select": return undefined;
            case "select_object":
            case "select_colour": return selection;
            case "download_object_model": return undefined;
            default: throw new Error(`unexpected ${command}`);
        }
    });
}

/** Lets the store's requests settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function callsTo(command: string) {
    return invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
}

async function opened() {
    backend();
    smart().open(PATH, BLEED);
    await settle();
}

describe("smartSelectStore", () => {
    beforeEach(() => {
        invoke.mockReset();
        channels.length = 0;
        localStorage.clear();
        smart().close();
        smart().setMode("object");
        useSmartSelectStore.setState({ model: null });
    });

    it("checks for the model when opened, and has it read the card", async () => {
        await opened();
        expect(smart().model).toBe("ready");
        expect(callsTo("prepare_object_select")).toEqual([{ path: PATH }]);
        expect(smart().preparing).toBe(false);
    });

    it("selects the object clicked, as fractions of the image, and places it on the card", async () => {
        await opened();
        // 31.5 mm across a 63 mm card with 3 mm bleed is halfway across the image.
        smart().click({ x: 31.5, y: 44 }, "new");
        await settle();

        const [args] = callsTo("select_object");
        expect(args).toMatchObject({ path: PATH, holes: true, preview: false });
        expect(args.pieces).toEqual([{ corners: [{ x: 0.5, y: 0.5 }], subtract: false, size: null }]);
        expect(args.deviation).toBeCloseTo(0.15 / 69);
        expect(smart().rings).toHaveLength(1);
        expect(smart().rings[0].map((v) => [v.x, v.y])).toEqual([[7, 7], [17, 7], [17, 17], [7, 17]]);
        expect([smart().candidates, smart().chosen]).toEqual([3, 1]);
    });

    it("makes each click a piece: a plain click starts again, Shift adds, Alt cuts out", async () => {
        await opened();
        // Cutting out of nothing means nothing.
        smart().click({ x: 10, y: 10 }, "subtract");
        expect(smart().pieces).toEqual([]);

        smart().click({ x: 10, y: 10 }, "new");
        smart().click({ x: 20, y: 10 }, "add");
        smart().click({ x: 30, y: 10 }, "subtract");
        await settle();
        expect(smart().pieces.map((piece) => piece.subtract)).toEqual([false, false, true]);
        // Every piece goes, each found on its own.
        expect(callsTo("select_object").at(-1)!.pieces).toHaveLength(3);

        smart().undoClick();
        expect(smart().pieces).toHaveLength(2);
        smart().click({ x: 40, y: 10 }, "new");
        expect(smart().pieces).toHaveLength(1);
    });

    it("shows what a click under the pointer would take, one request at a time", async () => {
        await opened();
        let answer!: (selection: SmartSelection) => void;
        invoke.mockImplementationOnce(() => new Promise((resolve) => {
            answer = resolve;
        }));
        smart().hoverAt({ x: 31.5, y: 44 });
        // Moving on while it works: only the latest point is asked for next.
        smart().hoverAt({ x: 10, y: 10 });
        smart().hoverAt({ x: 12, y: 12 });
        expect(callsTo("select_object")).toHaveLength(1);
        answer(SQUARE);
        await settle();
        await settle();
        const asked = callsTo("select_object");
        expect(asked).toHaveLength(2);
        expect(asked[0].pieces).toEqual([{ corners: [{ x: 0.5, y: 0.5 }], subtract: false, size: null }]);
        expect(asked.every((args) => args.preview)).toBe(true);
        expect(asked[1].pieces[0].corners[0].x).toBeCloseTo(15 / 69);
        expect(smart().hover).toMatchObject({ point: { x: 12, y: 12 }, candidates: 3, chosen: 1 });
        // The preview is not the selection.
        expect(smart().rings).toEqual([]);

        smart().hoverAt(null);
        expect(smart().hover).toBeNull();
    });

    it("takes the size the preview showed, and keeps a size picked for what is pointed at next", async () => {
        await opened();
        smart().hoverAt({ x: 10, y: 10 });
        await settle();
        smart().click({ x: 10, y: 10 }, "new");
        expect(smart().pieces[0].size).toBe(1);

        // One larger: the preview is asked for again at that size, which stays.
        smart().pick(1);
        expect(smart().size).toBe(2);
        await settle();
        expect(callsTo("select_object").at(-1)!.pieces).toEqual([{ corners: [expect.anything()], subtract: false, size: 2 }]);
        smart().hoverAt({ x: 40, y: 40 });
        await settle();
        expect(callsTo("select_object").at(-1)!.pieces[0].size).toBe(2);
        smart().autoSize();
        expect(smart().size).toBeNull();
    });

    it("resizes the last piece clicked when nothing is pointed at", async () => {
        await opened();
        smart().click({ x: 10, y: 10 }, "new");
        await settle();
        smart().pick(-1);
        await settle();
        expect(smart().pieces[0].size).toBe(0);
        expect(callsTo("select_object").at(-1)!.pieces[0].size).toBe(0);
    });

    it("adds or cuts out the object in a box dragged round it", async () => {
        await opened();
        smart().click({ x: 10, y: 10 }, "new");
        smart().box({ x: -3, y: -3 }, { x: 66, y: 91 }, "subtract");
        await settle();
        const [click, boxed] = callsTo("select_object").at(-1)!.pieces;
        expect(click.subtract).toBe(false);
        expect(boxed).toEqual({ corners: [{ x: 0, y: 0 }, { x: 1, y: 1 }], subtract: true, size: null });
    });

    it("uses the wand's settings for colour, adding and cutting out", async () => {
        await opened();
        smart().setMode("colour");
        smart().setTolerance(40);
        smart().setContiguous(false);
        smart().setFillHoles(true);
        smart().click({ x: 31.5, y: 44 }, "new");
        smart().click({ x: 31.5, y: 44 }, "subtract");
        await settle();
        const args = callsTo("select_colour").at(-1)!;
        expect(args).toMatchObject({ path: PATH, tolerance: 40, contiguous: false, holes: false });
        expect(args.clicks).toEqual([{ x: 0.5, y: 0.5, subtract: false }, { x: 0.5, y: 0.5, subtract: true }]);
        // Kept for next time.
        expect(localStorage.getItem("proxkit.cardArt.smartSelect.tolerance")).toBe("40");
        expect(localStorage.getItem("proxkit.cardArt.smartSelect.mode")).toBe("colour");
    });

    it("drops a selection that arrives after a newer click", async () => {
        await opened();
        let answer!: (selection: SmartSelection) => void;
        invoke.mockImplementationOnce(() => new Promise((resolve) => {
            answer = resolve;
        }));
        smart().click({ x: 10, y: 10 }, "new");
        backend({ selection: { ...SQUARE, rings: [] } });
        smart().click({ x: 20, y: 10 }, "new");
        await settle();
        answer(SQUARE);
        await settle();
        expect(smart().rings).toEqual([]);
    });

    it("waits for the model to be downloaded, then selects what was clicked", async () => {
        backend({ ready: false });
        smart().open(PATH, BLEED);
        await settle();
        expect(smart().model).toBe("missing");
        smart().click({ x: 10, y: 10 }, "new");
        await settle();
        expect(callsTo("select_object")).toEqual([]);

        backend();
        const downloading = smart().downloadModel();
        expect(smart().model).toBe("downloading");
        channels[0].onmessage({ received: 30, total: 60 });
        expect(smart().downloaded).toBe(0.5);
        await downloading;
        expect(smart().model).toBe("ready");
        expect(callsTo("select_object")).toHaveLength(1);
        expect(smart().rings).toHaveLength(1);
    });

    it("says why a download failed, and lets it be tried again", async () => {
        backend({ ready: false });
        smart().open(PATH, BLEED);
        await settle();
        invoke.mockRejectedValueOnce("Could not download the model: offline");
        await smart().downloadModel();
        expect(smart().model).toBe("missing");
        expect(smart().error).toContain("offline");
    });

    it("hands over the selection for an area, and starts again", async () => {
        await opened();
        expect(smart().take()).toBeNull();
        smart().click({ x: 10, y: 10 }, "new");
        await settle();
        const rings = smart().take();
        expect(rings).toHaveLength(1);
        expect(smart().rings).toEqual([]);
        expect(smart().pieces).toEqual([]);
    });
});
