// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CardArtCanvas } from "./CardArtCanvas";
import { useCardArtStore, type CardArtTool } from "../../stores/cardArtStore";
import { useMarqueeStore } from "../../stores/marqueeStore";
import { useSmartSelectStore } from "../../stores/smartSelectStore";
import { useTextReviewStore } from "../../stores/textReviewStore";
import type { FoundText } from "../../types/generated/FoundText";
import type { SmartSelection } from "../../types/generated/SmartSelection";
import type { TracedText } from "../../types/generated/TracedText";
import { createArea } from "../../utils/cardArt/shapes";
import type { AreaShape, LineShape, Shape } from "../../utils/cardArt/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
    invoke,
    convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

/** Reports a fixed size at once, as the real observer would on first layout. */
class FixedSizeObserver {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
    }
    observe() {
        this.callback(
            [{ contentRect: { width: 800, height: 1000 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver
        );
    }
    unobserve() {}
    disconnect() {}
}

const store = () => useCardArtStore.getState();

/** Where the canvas draws the card: its top-left corner on screen, and pixels per mm. */
function viewOf(svg: SVGSVGElement) {
    const transform = svg.querySelector("g")!.getAttribute("transform")!;
    const [x, y, scale] = transform.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    return { x, y, scale };
}

function setup() {
    const view = render(<CardArtCanvas />);
    const svg = view.container.querySelector("svg")!;
    const { x, y, scale } = viewOf(svg);
    // happy-dom lays nothing out, so the container sits at 0,0.
    const at = (cardX: number, cardY: number) => ({ clientX: x + cardX * scale, clientY: y + cardY * scale });
    const click = (cardX: number, cardY: number, options: { shiftKey?: boolean } = {}) => {
        fireEvent.pointerDown(svg, { ...at(cardX, cardY), button: 0, pointerId: 1, ...options });
        fireEvent.pointerUp(svg, { ...at(cardX, cardY), button: 0, pointerId: 1, ...options });
    };
    return { view, svg, at, click };
}

function useTool(tool: CardArtTool) {
    act(() => store().setTool(tool));
}

/** Lets the double-click guard after finishing a shape run out. */
function afterFinishing() {
    const now = performance.now();
    while (performance.now() - now < 400) { /* wait */ }
}

describe("CardArtCanvas", () => {
    beforeEach(() => {
        globalThis.ResizeObserver = FixedSizeObserver as unknown as typeof ResizeObserver;
        store().reset();
        useTextReviewStore.getState().cancel();
        invoke.mockReset();
    });
    afterEach(cleanup);

    it("traces an area by clicking round it and closing on the first point", () => {
        const { svg, click } = setup();
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        click(10.1, 10.1);

        const [area] = store().shapes;
        // New areas are filled, not outlined, unless asked.
        expect(area).toMatchObject({ kind: "area", name: "Area 1", outline: false });
        expect(area.kind === "area" && area.rings).toEqual([[
            { x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 20 },
        ]]);
        expect(store().selectedId).toBe(area.id);
        expect(svg.querySelector(`[data-shape="${area.id}"]`)).not.toBeNull();
    });

    it("traces a line and finishes it with Enter", () => {
        const { svg, click } = setup();
        useTool("line");
        click(5, 5);
        click(20, 5);
        click(20, 15);
        fireEvent.keyDown(svg, { key: "Backspace" });
        fireEvent.keyDown(svg, { key: "Enter" });

        expect(store().shapes).toHaveLength(1);
        expect(store().shapes[0]).toMatchObject({
            kind: "line",
            closed: false,
            points: [{ x: 5, y: 5 }, { x: 20, y: 5 }],
        });
    });

    it("drags a point as one undoable step, and deletes with the keyboard", () => {
        const { svg, at, click } = setup();
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        fireEvent.keyDown(svg, { key: "Enter" });
        useTool("select");

        const handle = svg.querySelector('[data-vertex="0:1"]')!;
        expect(handle).not.toBeNull();
        fireEvent.pointerDown(handle, { ...at(30, 10), button: 0, pointerId: 2 });
        fireEvent.pointerMove(svg, { ...at(35, 12), pointerId: 2 });
        fireEvent.pointerMove(svg, { ...at(40, 12), pointerId: 2 });
        fireEvent.pointerUp(svg, { ...at(40, 12), pointerId: 2 });

        const moved = store().shapes[0];
        expect(moved.kind === "area" && moved.rings[0][1]).toEqual({ x: 40, y: 12 });
        expect(store().past).toHaveLength(2);

        fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
        const undone = store().shapes[0];
        expect(undone.kind === "area" && undone.rings[0][1]).toEqual({ x: 30, y: 10 });

        // The point is still selected from the drag; Delete takes the shape
        // with it, since a triangle cannot lose a point.
        fireEvent.keyDown(svg, { key: "Delete" });
        expect(store().shapes).toHaveLength(0);
    });

    it("cuts a hole in the selected area", () => {
        const { svg, click } = setup();
        useTool("area");
        click(10, 10);
        click(50, 10);
        click(50, 50);
        click(10, 50);
        fireEvent.keyDown(svg, { key: "Enter" });
        afterFinishing();

        useTool("hole");
        click(20, 20);
        click(30, 20);
        click(30, 30);
        fireEvent.keyDown(svg, { key: "Enter" });

        const area = store().shapes[0];
        expect(area.kind === "area" && area.rings).toHaveLength(2);
        expect(store().tool).toBe("select");
    });

    it("selects a shape by clicking it and clears the selection on empty card", () => {
        const { svg, click } = setup();
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        fireEvent.keyDown(svg, { key: "Enter" });
        useTool("select");
        act(() => store().select(null));

        const id = store().shapes[0].id;
        const body = svg.querySelector(`[data-shape="${id}"]`)!;
        fireEvent.pointerDown(body, { clientX: 0, clientY: 0, button: 0, pointerId: 3 });
        fireEvent.pointerUp(svg, { clientX: 0, clientY: 0, button: 0, pointerId: 3 });
        expect(store().selectedId).toBe(id);
        // A click without movement is a selection, not a move.
        expect(store().past).toHaveLength(1);

        click(50, 80);
        expect(store().selectedId).toBeNull();
    });

    it("places corners with a click and pulls out handles with a drag, as a pen tool does", () => {
        const { svg, at, click } = setup();
        useTool("line");
        click(10, 10);
        // Dragging on from a point pulls its handles out either side of it.
        fireEvent.pointerDown(svg, { ...at(30, 10), button: 0, pointerId: 1 });
        fireEvent.pointerMove(svg, { ...at(32, 10), pointerId: 1 });
        fireEvent.pointerMove(svg, { ...at(34, 10), pointerId: 1 });
        fireEvent.pointerUp(svg, { ...at(34, 10), button: 0, pointerId: 1 });
        // With Alt, just the one ahead.
        fireEvent.pointerDown(svg, { ...at(50, 20), button: 0, pointerId: 1 });
        fireEvent.pointerMove(svg, { ...at(50, 23), pointerId: 1, altKey: true });
        fireEvent.pointerUp(svg, { ...at(50, 23), button: 0, pointerId: 1 });
        fireEvent.keyDown(svg, { key: "Enter" });

        const line = store().shapes[0];
        expect(line.kind === "line" && line.points).toEqual([
            { x: 10, y: 10 },
            { x: 30, y: 10, handleIn: { x: -4, y: 0 }, handleOut: { x: 4, y: 0 }, smooth: true },
            { x: 50, y: 20, handleOut: { x: 0, y: 3 } },
        ]);
    });

    it("switches a point between corner and curve by double-clicking it, or with C", () => {
        const { svg, at, click } = setup();
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        fireEvent.keyDown(svg, { key: "Enter" });
        useTool("select");

        const handle = () => svg.querySelector('[data-vertex="0:1"]')!;
        expect(handle().tagName.toLowerCase()).toBe("rect");
        fireEvent.doubleClick(handle(), at(30, 10));
        const curved = store().shapes[0];
        const point = curved.kind === "area" ? curved.rings[0][1] : null;
        expect(point).toMatchObject({ x: 30, y: 10, smooth: true });
        // Made smooth, it gets handles to curve the path through it.
        expect(point?.handleIn && point.handleOut).toBeTruthy();
        // Curve points are drawn round, corners square.
        expect(handle().tagName.toLowerCase()).toBe("circle");

        // The double-click left the point selected; C switches it back.
        fireEvent.keyDown(svg, { key: "c" });
        const cornered = store().shapes[0];
        expect(cornered.kind === "area" && cornered.rings[0][1]).toEqual({ x: 30, y: 10 });
    });

    it("previews an area's changes to the card image", () => {
        const lightened: AreaShape = {
            id: "lightened",
            kind: "area",
            name: "Area 1",
            rings: [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 20 }]],
            fill: { type: "none", params: {} },
            outline: false,
            adjust: { lightness: 40 },
        };
        act(() => {
            store().setImage({ kind: "blob", url: "blob:card" });
            store().commit(() => [lightened]);
        });
        const { svg } = setup();

        const matrix = svg.querySelector("feColorMatrix");
        expect(matrix?.getAttribute("values")).toBe("0.6 0 0 0 0.4 0 0.6 0 0 0.4 0 0 0.6 0 0.4 0 0 0 1 0");
        // Once faint over the bleed, once at full strength on the card.
        expect(svg.querySelectorAll('image[filter*="lightened"]')).toHaveLength(2);

        act(() => store().commit((list) => list.map((shape) => ({ ...shape, hidden: true }))));
        expect(svg.querySelector("feColorMatrix")).toBeNull();
    });

    it("leaves a point alone when it is only clicked, and drags it by how far the pointer moves", () => {
        const { svg, at, click } = setup();
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        fireEvent.keyDown(svg, { key: "Enter" });
        useTool("select");

        const handle = svg.querySelector('[data-vertex="0:1"]')!;
        const offCentre = (x: number, y: number, pointerId: number) => ({
            clientX: at(x, y).clientX + 2,
            clientY: at(x, y).clientY + 1,
            button: 0,
            pointerId,
        });
        const point = () => {
            const area = store().shapes[0];
            return area.kind === "area" ? area.rings[0][1] : null;
        };

        // Pressed off-centre, with a pixel of jitter: no change, no undo step.
        fireEvent.pointerDown(handle, offCentre(30, 10, 4));
        fireEvent.pointerMove(svg, { ...offCentre(30, 10, 4), clientX: offCentre(30, 10, 4).clientX + 1 });
        fireEvent.pointerUp(svg, offCentre(30, 10, 4));
        expect(point()).toEqual({ x: 30, y: 10 });
        expect(store().past).toHaveLength(1);

        // Dragged: it keeps its place under the pointer rather than jumping to it.
        fireEvent.pointerDown(handle, offCentre(30, 10, 5));
        fireEvent.pointerMove(svg, offCentre(35, 10, 5));
        fireEvent.pointerUp(svg, offCentre(35, 10, 5));
        expect(point()).toEqual({ x: 35, y: 10 });
    });

    it("shows a chosen point's handles, and drags one round with the other in line", () => {
        const { svg, at } = setup();
        const bend: LineShape = {
            id: "l",
            kind: "line",
            name: "Line 1",
            closed: false,
            points: [
                { x: 10, y: 10 },
                { x: 30, y: 10, handleIn: { x: -5, y: 0 }, handleOut: { x: 5, y: 0 }, smooth: true },
                { x: 50, y: 10 },
            ],
        };
        act(() => store().commit(() => [bend]));
        act(() => store().select("l"));
        expect(svg.querySelector("[data-handle]")).toBeNull();

        fireEvent.pointerDown(svg.querySelector('[data-vertex="0:1"]')!, { ...at(30, 10), button: 0, pointerId: 1 });
        fireEvent.pointerUp(svg, { ...at(30, 10), button: 0, pointerId: 1 });
        expect(svg.querySelectorAll("[data-handle]")).toHaveLength(2);

        fireEvent.pointerDown(svg.querySelector('[data-handle="0:1:out"]')!, { ...at(35, 10), button: 0, pointerId: 1 });
        fireEvent.pointerMove(svg, { ...at(32, 13), pointerId: 1 });
        fireEvent.pointerMove(svg, { ...at(30, 15), pointerId: 1 });
        fireEvent.pointerUp(svg, { ...at(30, 15), button: 0, pointerId: 1 });
        const point = () => {
            const shape = store().shapes[0];
            return shape.kind === "line" ? shape.points[1] : null;
        };
        expect(point()).toEqual({ x: 30, y: 10, handleIn: { x: 0, y: -5 }, handleOut: { x: 0, y: 5 }, smooth: true });

        // One step to undo.
        fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
        expect(point()).toEqual(bend.points[1]);
    });

    it("adds the background round the selected area with B, selected by clicking it like any area", () => {
        const { svg, at, click } = setup();
        useTool("area");
        click(20, 20);
        click(40, 20);
        click(40, 60);
        click(20, 60);
        fireEvent.keyDown(svg, { key: "Enter" });
        useTool("select");
        const towerId = store().shapes[0].id;

        fireEvent.keyDown(svg, { key: "b" });
        expect(store().shapes.map((shape) => shape.name)).toEqual(["Background 1", "Area 1"]);
        const background = store().shapes[0];
        expect(store().selectedIds).toEqual([background.id]);
        expect(background.kind === "area" && background.rings).toHaveLength(2);

        // Clicking it anywhere picks it, and the tower inside it is still its own.
        act(() => store().select(null));
        const pick = (id: string, x: number, y: number) => {
            fireEvent.pointerDown(svg.querySelector(`path[data-shape="${id}"]`)!, { ...at(x, y), button: 0, pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(x, y), button: 0, pointerId: 1 });
        };
        pick(background.id, 5, 80);
        expect(store().selectedIds).toEqual([background.id]);
        pick(towerId, 30, 40);
        expect(store().selectedIds).toEqual([towerId]);

        // Ctrl+Shift+[ sends it to the back and ] brings it to the front, by
        // the keys' place - with Shift they type braces.
        fireEvent.keyDown(svg, { key: "{", code: "BracketLeft", ctrlKey: true, shiftKey: true });
        expect(store().shapes.map((shape) => shape.name)).toEqual(["Area 1", "Background 1"]);
        fireEvent.keyDown(svg, { key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true });
        expect(store().shapes.map((shape) => shape.name)).toEqual(["Background 1", "Area 1"]);
    });

    it("shows each area in its own colour, and brings hidden shapes back", () => {
        const { svg, click } = setup();
        useTool("area");
        for (const [x, y] of [[10, 10], [20, 10], [20, 20]]) click(x, y);
        fireEvent.keyDown(svg, { key: "Enter" });
        afterFinishing();
        for (const [x, y] of [[30, 30], [40, 30], [40, 40]]) click(x, y);
        fireEvent.keyDown(svg, { key: "Enter" });
        const [first, second] = store().shapes;
        const colourOf = (id: string) => svg.querySelector(`path[data-shape="${id}"]`)!.getAttribute("fill");
        expect(colourOf(first.id)).not.toBe(colourOf(second.id));

        act(() => store().commit((list) => list.map((shape) => ({ ...shape, hidden: true }))));
        expect(svg.querySelector(`path[data-shape="${first.id}"]`)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show 2 hidden shapes" }));
        expect(store().shapes.every((shape) => !("hidden" in shape))).toBe(true);
        expect(screen.queryByRole("button", { name: /hidden/ })).toBeNull();
    });

    it("cuts a hole with the toolbar's Hole tool, which needs an area selected", () => {
        const { svg, click } = setup();
        const hole = () => screen.getByRole("button", { name: "Hole" });

        expect(hole().hasAttribute("disabled")).toBe(true);
        fireEvent.keyDown(svg, { key: "o" });
        expect(store().tool).toBe("select");

        useTool("area");
        click(10, 10);
        click(50, 10);
        click(50, 50);
        click(10, 50);
        fireEvent.keyDown(svg, { key: "Enter" });
        afterFinishing();

        expect(hole().hasAttribute("disabled")).toBe(false);
        fireEvent.click(hole());
        expect(store().tool).toBe("hole");
        expect(hole().getAttribute("aria-pressed")).toBe("true");

        click(20, 20);
        click(30, 20);
        click(30, 30);
        fireEvent.keyDown(svg, { key: "Enter" });
        const area = store().shapes[0];
        expect(area.kind === "area" && area.rings).toHaveLength(2);
        expect(store().tool).toBe("select");

        // O does the same, and hole mode ends once no area is selected.
        fireEvent.keyDown(svg, { key: "o" });
        expect(store().tool).toBe("hole");
        act(() => store().select(null));
        expect(store().tool).toBe("select");
    });

    it("zooms while Z is held, in as the pointer goes up and out as it goes down", () => {
        const { svg, at, click } = setup();
        const start = viewOf(svg);
        const from = at(30, 40);
        const moveTo = (dy: number) => {
            fireEvent.pointerMove(svg, { clientX: from.clientX, clientY: from.clientY + dy, pointerId: 1 });
        };

        fireEvent.keyDown(svg, { key: "z" });
        expect(svg.style.cursor).toBe("zoom-in");
        moveTo(0);
        moveTo(-100);
        const zoomed = viewOf(svg);
        expect(zoomed.scale).toBeCloseTo(start.scale * Math.exp(0.5));
        // About where it started: the same spot on the card is still under that point.
        expect(zoomed.x + 30 * zoomed.scale).toBeCloseTo(from.clientX);
        expect(zoomed.y + 40 * zoomed.scale).toBeCloseTo(from.clientY);

        moveTo(60);
        expect(viewOf(svg).scale).toBeLessThan(start.scale);
        expect(svg.style.cursor).toBe("zoom-out");
        // Back at the starting height, back to the starting zoom.
        moveTo(0);
        expect(viewOf(svg).scale).toBeCloseTo(start.scale);

        // Fit while zooming: the next move starts again from there rather than jumping back.
        moveTo(-100);
        fireEvent.keyDown(svg, { key: "f" });
        moveTo(-100);
        expect(viewOf(svg).scale).toBeCloseTo(start.scale);
        moveTo(-200);
        expect(viewOf(svg).scale).toBeCloseTo(start.scale * Math.exp(0.5));

        // Clicks while it is held place nothing.
        useTool("area");
        click(10, 10);
        click(30, 10);
        click(30, 20);
        fireEvent.keyDown(svg, { key: "Enter" });
        expect(store().shapes).toHaveLength(0);

        fireEvent.keyUp(svg, { key: "z" });
        expect(svg.style.cursor).toBe("crosshair");
        const released = viewOf(svg);
        moveTo(-300);
        expect(viewOf(svg)).toEqual(released);

        // Letting go of Z in another window ends it too.
        fireEvent.keyDown(svg, { key: "z" });
        fireEvent(window, new Event("blur"));
        moveTo(0);
        moveTo(-100);
        expect(viewOf(svg)).toEqual(released);
    });

    describe("selecting several shapes", () => {
        const stroke = (id: string, x: number): LineShape => ({
            id, kind: "line", name: id, points: [{ x, y: 20 }, { x: x + 5, y: 20 }], closed: false,
        });
        const shapeAt = (svg: SVGSVGElement, id: string) => svg.querySelector(`[data-shape="${id}"]`)!;

        beforeEach(() => {
            act(() => store().commit(() => [stroke("a", 10), stroke("b", 20), stroke("c", 40)]));
        });

        it("selects what a box dragged round them takes in, and deletes them in one step", () => {
            const { svg, at } = setup();
            fireEvent.pointerDown(svg, { ...at(5, 15), button: 0, pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(20, 22), pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(30, 25), pointerId: 1 });
            expect(svg.querySelectorAll("rect[stroke-dasharray]")).toHaveLength(1);
            fireEvent.pointerUp(svg, { ...at(30, 25), button: 0, pointerId: 1 });
            expect(store().selectedIds).toEqual(["a", "b"]);
            expect(store().selectedId).toBeNull();

            fireEvent.keyDown(svg, { key: "Delete" });
            expect(store().shapes.map((shape) => shape.id)).toEqual(["c"]);
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(store().shapes).toHaveLength(3);

            // A click on nothing clears the selection.
            store().selectShapes(["a", "c"]);
            fireEvent.pointerDown(svg, { ...at(50, 60), button: 0, pointerId: 2 });
            fireEvent.pointerUp(svg, { ...at(50, 60), button: 0, pointerId: 2 });
            expect(store().selectedIds).toEqual([]);
        });

        it("boxes in areas it reaches into, and Shift-drags from an area to add more, for one background round them", () => {
            const square = (x0: number, y0: number) => [
                { x: x0, y: y0 }, { x: x0 + 10, y: y0 }, { x: x0 + 10, y: y0 + 10 }, { x: x0, y: y0 + 10 },
            ];
            const left = { ...createArea(square(5, 40), []), id: "left" };
            const right = { ...createArea(square(30, 40), []), id: "right" };
            const below = { ...createArea(square(30, 70), []), id: "below" };
            act(() => store().commit(() => [left, right, below]));
            const { svg, at } = setup();

            // From outside them, a box reaching part way into two areas takes both.
            fireEvent.pointerDown(svg, { ...at(1, 45), button: 0, pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(20, 46), pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(35, 46), pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(35, 46), button: 0, pointerId: 1 });
            expect(store().selectedIds).toEqual(["left", "right"]);

            // Shift-dragging from an area boxes in more rather than moving it.
            fireEvent.pointerDown(shapeAt(svg, "right"), { ...at(35, 45), button: 0, pointerId: 2, shiftKey: true });
            fireEvent.pointerMove(svg, { ...at(36, 60), pointerId: 2, shiftKey: true });
            fireEvent.pointerMove(svg, { ...at(38, 75), pointerId: 2, shiftKey: true });
            fireEvent.pointerUp(svg, { ...at(38, 75), button: 0, pointerId: 2, shiftKey: true });
            expect(store().selectedIds).toEqual(["left", "right", "below"]);
            expect((store().shapes[1] as AreaShape).rings).toEqual(right.rings);

            fireEvent.keyDown(svg, { key: "b" });
            const background = store().shapes[0] as AreaShape;
            expect(background.name).toBe("Background 1");
            // The card, with a hole for each of the three.
            expect(background.rings).toHaveLength(4);
            expect(store().selectedId).toBe(background.id);
        });

        it("draws lines as hairlines that stay the same width at any zoom", () => {
            const { svg } = setup();
            const path = svg.querySelector('[data-line-path="a"]')!;
            expect(path.getAttribute("stroke-width")).toBe("1.5");
            expect(path.getAttribute("vector-effect")).toBe("non-scaling-stroke");
        });

        it("adds and takes away with Shift, takes all with Ctrl+A, and moves them all together", () => {
            const { svg, at } = setup();
            fireEvent.pointerDown(shapeAt(svg, "a"), { ...at(12, 20), button: 0, pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(12, 20), button: 0, pointerId: 1 });
            fireEvent.pointerDown(shapeAt(svg, "c"), { ...at(42, 20), button: 0, pointerId: 1, shiftKey: true });
            fireEvent.pointerUp(svg, { ...at(42, 20), button: 0, pointerId: 1, shiftKey: true });
            expect(store().selectedIds).toEqual(["a", "c"]);
            fireEvent.pointerDown(shapeAt(svg, "a"), { ...at(12, 20), button: 0, pointerId: 1, shiftKey: true });
            fireEvent.pointerUp(svg, { ...at(12, 20), button: 0, pointerId: 1, shiftKey: true });
            expect(store().selectedIds).toEqual(["c"]);

            fireEvent.keyDown(svg, { key: "a", ctrlKey: true });
            expect(store().selectedIds).toEqual(["a", "b", "c"]);

            fireEvent.pointerDown(shapeAt(svg, "b"), { ...at(22, 20), button: 0, pointerId: 3 });
            fireEvent.pointerMove(svg, { ...at(24, 22), pointerId: 3 });
            fireEvent.pointerMove(svg, { ...at(27, 25), pointerId: 3 });
            fireEvent.pointerUp(svg, { ...at(27, 25), button: 0, pointerId: 3 });
            const starts = store().shapes.map((shape) => shape.kind === "line" && shape.points[0]);
            expect(starts).toEqual([{ x: 15, y: 25 }, { x: 25, y: 25 }, { x: 45, y: 25 }]);
            expect(store().past).toHaveLength(2);

            // A click on one of them without moving picks out just that one.
            fireEvent.pointerDown(shapeAt(svg, "b"), { ...at(27, 25), button: 0, pointerId: 4 });
            fireEvent.pointerUp(svg, { ...at(27, 25), button: 0, pointerId: 4 });
            expect(store().selectedIds).toEqual(["b"]);
        });
    });

    describe("text tracing", () => {
        const PATH = "C:/cards/card.png";

        /**
         * Three words in a 690 x 940 image - 10px a mm over a card with 3mm
         * bleed - at x 7, 22 and 37mm, 3mm tall from y 37mm.
         */
        const FOUND: FoundText = {
            width: 690,
            height: 940,
            words: [100, 250, 400].map((left) => ({
                corners: [
                    { x: left, y: 400 },
                    { x: left + 100, y: 400 },
                    { x: left + 100, y: 430 },
                    { x: left, y: 430 },
                ],
                line: 0,
            })),
        };

        const stroke = (x: number) => ({
            points: [
                { x, y: 410, handleIn: null, handleOut: null, smooth: false },
                { x: x + 50, y: 410, handleIn: null, handleOut: null, smooth: false },
            ],
            closed: false,
        });

        const wordBoxes = (svg: SVGSVGElement) => [...svg.querySelectorAll("[data-word]")];

        it("needs the card's artwork on disk", () => {
            setup();
            expect(screen.getByRole("button", { name: "Text" }).hasAttribute("disabled")).toBe(true);
        });

        it("finds the words, takes out the ones deleted, and traces the rest into lines", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, at } = setup();
            invoke.mockResolvedValueOnce(FOUND);

            fireEvent.keyDown(svg, { key: "t" });
            expect(store().tool).toBe("text");
            expect(invoke).toHaveBeenCalledWith("find_card_text", { path: PATH });
            await waitFor(() => expect(wordBoxes(svg)).toHaveLength(3));

            // Click the middle word and delete it; undo and redo work on the words.
            const middle = wordBoxes(svg)[1];
            fireEvent.pointerDown(middle, { ...at(27, 38), button: 0, pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(27, 38), button: 0, pointerId: 1 });
            expect(middle.getAttribute("fill-opacity")).toBe("0.4");
            fireEvent.keyDown(svg, { key: "Delete" });
            expect(wordBoxes(svg)).toHaveLength(2);
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(wordBoxes(svg)).toHaveLength(3);
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true, shiftKey: true });
            expect(wordBoxes(svg)).toHaveLength(2);
            expect(store().shapes).toEqual([]);

            // A box dragged round the first word selects just that one.
            fireEvent.pointerDown(svg, { ...at(4, 34), button: 0, pointerId: 2 });
            fireEvent.pointerMove(svg, { ...at(12, 38), pointerId: 2 });
            fireEvent.pointerMove(svg, { ...at(19, 42), pointerId: 2 });
            fireEvent.pointerUp(svg, { ...at(19, 42), button: 0, pointerId: 2 });
            expect(wordBoxes(svg).map((box) => box.getAttribute("fill-opacity"))).toEqual(["0.4", "0.08"]);

            const traced: TracedText = { width: 690, height: 940, words: [[stroke(110), stroke(170)], [stroke(410)]] };
            invoke.mockResolvedValueOnce(traced);
            fireEvent.keyDown(svg, { key: "Enter" });

            await waitFor(() => expect(store().shapes).toHaveLength(3));
            expect(invoke).toHaveBeenLastCalledWith("trace_card_text", {
                path: PATH,
                words: [FOUND.words[0].corners, FOUND.words[2].corners],
                // The pen's line, and how far a path may stray, in the image's pixels: 10 a mm here.
                penWidth: useTextReviewStore.getState().penWidth * 10,
                deviation: useTextReviewStore.getState().deviation * 10,
            });
            expect(store().shapes.map((shape) => [shape.group, shape.name])).toEqual([
                ["Text 1", "Stroke 1"], ["Text 1", "Stroke 2"], ["Text 2", "Stroke 1"],
            ]);
            expect(store().shapes[0]).toMatchObject({ kind: "line", points: [{ x: 8, y: 38 }, { x: 13, y: 38 }] });
            expect(store().tool).toBe("select");
            expect(wordBoxes(svg)).toHaveLength(0);

            // All in one undo step.
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(store().shapes).toEqual([]);
        });

        it("stops when another tool is picked, or with Escape once nothing is selected", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg } = setup();
            invoke.mockResolvedValue(FOUND);

            fireEvent.keyDown(svg, { key: "t" });
            await waitFor(() => expect(wordBoxes(svg)).toHaveLength(3));
            fireEvent.keyDown(svg, { key: "a" });
            expect(store().tool).toBe("area");
            expect(useTextReviewStore.getState().status).toBeNull();
            expect(wordBoxes(svg)).toHaveLength(0);

            fireEvent.keyDown(svg, { key: "t" });
            await waitFor(() => expect(wordBoxes(svg)).toHaveLength(3));
            fireEvent.keyDown(svg, { key: "a", ctrlKey: true });
            fireEvent.keyDown(svg, { key: "Escape" });
            expect(store().tool).toBe("text");
            expect(useTextReviewStore.getState().selected).toEqual([]);
            fireEvent.keyDown(svg, { key: "Escape" });
            expect(store().tool).toBe("select");
        });
    });

    describe("copy and paste", () => {
        const line = (name: string, x: number): LineShape => ({
            id: crypto.randomUUID(), kind: "line", name, closed: false, points: [{ x, y: 10 }, { x: x + 4, y: 20 }],
        });
        const xs = (shape: Shape) => (shape as LineShape).points.map((p) => p.x);

        it("pastes copied lines centred on the pointer, selected and ready to move", () => {
            const original = line("Line 1", 10);
            act(() => store().commit(() => [original]));
            act(() => store().select(original.id));
            const { svg, at } = setup();
            fireEvent.keyDown(svg, { key: "c", ctrlKey: true });
            fireEvent.pointerMove(svg, { ...at(40, 50), pointerId: 1 });
            fireEvent.keyDown(svg, { key: "v", ctrlKey: true });

            expect(store().shapes).toHaveLength(2);
            const pasted = store().shapes[1] as LineShape;
            expect(pasted.name).toBe("Line 2");
            expect(pasted.points).toEqual([{ x: 38, y: 45 }, { x: 42, y: 55 }]);
            expect(store().selectedIds).toEqual([pasted.id]);
            // One undo step takes it back.
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(store().shapes).toEqual([original]);
        });

        it("pastes in place with Ctrl+Shift+V, a step on each time away from the canvas, and cuts with Ctrl+X", () => {
            const original = line("Line 1", 10);
            act(() => store().commit(() => [original]));
            act(() => store().select(original.id));
            const { svg } = setup();
            fireEvent.keyDown(svg, { key: "x", ctrlKey: true });
            expect(store().shapes).toEqual([]);

            fireEvent.keyDown(svg, { key: "V", ctrlKey: true, shiftKey: true });
            expect(xs(store().shapes[0])).toEqual([10, 14]);
            fireEvent.keyDown(svg, { key: "v", ctrlKey: true });
            fireEvent.keyDown(svg, { key: "v", ctrlKey: true });
            expect(store().shapes.map(xs)).toEqual([[10, 14], [12, 16], [14, 18]]);
            expect(store().shapes.map((shape) => shape.name)).toEqual(["Line 1", "Line 2", "Line 3"]);
        });
    });

    describe("marquee", () => {
        const square = (x0: number, y0: number, x1: number, y1: number) => [
            { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
        ];
        const drag = (svg: SVGSVGElement, at: (x: number, y: number) => object, from: [number, number], to: [number, number], keys: object = {}) => {
            fireEvent.pointerDown(svg, { ...at(...from), button: 0, pointerId: 1, ...keys });
            fireEvent.pointerMove(svg, { ...at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), pointerId: 1, ...keys });
            fireEvent.pointerMove(svg, { ...at(...to), pointerId: 1, ...keys });
            fireEvent.pointerUp(svg, { ...at(...to), button: 0, pointerId: 1, ...keys });
        };
        const region = (svg: SVGSVGElement) => svg.querySelector("[data-testid='marquee-region'] path");

        beforeEach(() => useMarqueeStore.getState().clear());

        it("cuts the part of an area boxed out of it with Delete, as one undo step", async () => {
            const area = { ...createArea(square(0, 0, 30, 30), []), name: "Area 1" };
            act(() => store().commit(() => [area]));
            const { svg, at } = setup();
            fireEvent.keyDown(svg, { key: "m" });
            expect(store().tool).toBe("marquee");

            // Starting on the area boxes it - the area does not move.
            drag(svg, at, [20, -5], [40, 40]);
            expect(store().shapes).toEqual([area]);
            expect(region(svg)).not.toBeNull();
            expect(screen.getByRole("button", { name: /Cut from Area 1/ }).hasAttribute("disabled")).toBe(false);

            fireEvent.keyDown(svg, { key: "Delete" });
            await waitFor(() => expect(store().shapes[0]).not.toEqual(area));
            const left = store().shapes[0] as AreaShape;
            expect(left.id).toBe(area.id);
            expect(Math.max(...left.rings[0].map((v) => v.x))).toBeCloseTo(20);
            expect(store().selectedId).toBe(area.id);
            expect(region(svg)).toBeNull();

            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(store().shapes).toEqual([area]);
        });

        it("adds boxes with Shift, takes them away with Alt, and takes back the last with Backspace", () => {
            const { svg, at } = setup();
            useTool("marquee");
            drag(svg, at, [5, 5], [15, 15]);
            drag(svg, at, [30, 5], [40, 15], { shiftKey: true });
            expect(useMarqueeStore.getState().rings).toHaveLength(2);
            drag(svg, at, [7, 7], [12, 12], { altKey: true });
            expect(useMarqueeStore.getState().rings).toHaveLength(3);
            fireEvent.keyDown(svg, { key: "Backspace" });
            expect(useMarqueeStore.getState().rings).toHaveLength(2);
            // A plain click drops the region.
            fireEvent.pointerDown(svg, { ...at(50, 50), button: 0, pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(50, 50), button: 0, pointerId: 1 });
            expect(useMarqueeStore.getState().rings).toEqual([]);
        });

        it("makes the region an area with Enter, and Escape clears it, then stops", () => {
            const { svg, at } = setup();
            useTool("marquee");
            drag(svg, at, [5, 5], [15, 25]);
            fireEvent.keyDown(svg, { key: "Enter" });
            expect(store().shapes).toHaveLength(1);
            const made = store().shapes[0] as AreaShape;
            expect(made.rings[0].map((v) => [v.x, v.y]).sort()).toEqual([[15, 25], [15, 5], [5, 25], [5, 5]].sort());
            expect(store().selectedId).toBe(made.id);

            drag(svg, at, [5, 5], [15, 15]);
            fireEvent.keyDown(svg, { key: "Escape" });
            expect(useMarqueeStore.getState().rings).toEqual([]);
            expect(store().tool).toBe("marquee");
            fireEvent.keyDown(svg, { key: "Escape" });
            expect(store().tool).toBe("select");
        });
    });

    describe("smart select", () => {
        const PATH = "C:/cards/card.png";

        /** A square from 7 to 17 mm on the card: in a 690 x 940 image, 10px a mm with 3mm bleed. */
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

        const selection = (svg: SVGSVGElement) => svg.querySelector("[data-testid='smart-selection'] path");
        const callsTo = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

        beforeEach(() => {
            localStorage.clear();
            useSmartSelectStore.getState().close();
            useSmartSelectStore.getState().setMode("object");
            useSmartSelectStore.setState({
                objectModel: "sam21Large",
                models: { mobileSam: null, sam21Large: null },
                model: null,
                onGpu: null,
                kind: "new",
            });
            invoke.mockImplementation(async (command: string) => {
                if (command === "object_model_ready") return true;
                if (command === "prepare_object_select") return true;
                if (command === "select_object" || command === "select_colour") return SQUARE;
                return undefined;
            });
        });

        it("needs the card's artwork on disk", () => {
            setup();
            expect(screen.getByRole("button", { name: "Smart select" }).hasAttribute("disabled")).toBe(true);
        });

        it("selects the object clicked, adds to it, and makes it an area, staying on for the next", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, click } = setup();
            fireEvent.keyDown(svg, { key: "w" });
            expect(store().tool).toBe("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toEqual([{ model: "sam21Large", path: PATH }]));

            click(31.5, 44);
            await waitFor(() => expect(selection(svg)).not.toBeNull());
            expect(callsTo("select_object")[0].pieces).toEqual([{ point: { x: 0.5, y: 0.5 }, subtract: false, size: null }]);
            click(10, 44, { shiftKey: true });
            await waitFor(() => expect(callsTo("select_object")).toHaveLength(2));
            expect(callsTo("select_object")[1].pieces.map((p: { subtract: boolean }) => p.subtract)).toEqual([false, false]);

            await waitFor(() => expect(useSmartSelectStore.getState().busy).toBe(false));
            fireEvent.keyDown(svg, { key: "Enter" });
            expect(store().shapes).toHaveLength(1);
            const area = store().shapes[0] as AreaShape;
            expect(area.kind).toBe("area");
            expect(area.rings[0].map((v) => [v.x, v.y])).toEqual([[7, 7], [17, 7], [17, 17], [7, 17]]);
            expect(store().selectedId).toBe(area.id);
            expect(store().tool).toBe("smart");
            expect(selection(svg)).toBeNull();

            // With no clicks left to take back, undo takes back the area.
            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect(store().shapes).toEqual([]);
        });

        it("takes no box: a press dragged away is no click", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, at } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            fireEvent.pointerDown(svg, { ...at(-3, -3), button: 0, pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(30, 40), pointerId: 1 });
            fireEvent.pointerMove(svg, { ...at(66, 91), pointerId: 1 });
            fireEvent.pointerUp(svg, { ...at(66, 91), button: 0, pointerId: 1 });
            await act(async () => {});
            expect(useSmartSelectStore.getState().pieces).toEqual([]);
            expect(callsTo("select_object").filter((args) => !args.preview)).toEqual([]);
            expect(svg.querySelector("[data-testid='smart-selection'] rect")).toBeNull();
        });

        it("switches between the detailed and the fast model", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            expect(screen.getByRole("radio", { name: "Detailed" }).getAttribute("aria-checked")).toBe("true");

            fireEvent.click(screen.getByRole("radio", { name: "Fast" }));
            expect(useSmartSelectStore.getState().objectModel).toBe("mobileSam");
            await waitFor(() => expect(callsTo("prepare_object_select").at(-1)).toEqual({ model: "mobileSam", path: PATH }));
        });

        it("warns when the detailed model has to run on the processor", async () => {
            invoke.mockImplementation(async (command: string) => {
                if (command === "object_model_ready") return true;
                if (command === "prepare_object_select") return false;
                return SQUARE;
            });
            act(() => store().setImage({ kind: "path", path: PATH }));
            setup();
            useTool("smart");
            await waitFor(() => expect(screen.getByText(/running on the processor/)).toBeTruthy());
        });

        it("shows what a click under the pointer would take, in the colour of what the click would do", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, at } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            const preview = () => svg.querySelector("[data-testid='smart-preview']");

            fireEvent.pointerMove(svg, { ...at(31.5, 44), pointerId: 1 });
            await waitFor(() => expect(preview()).not.toBeNull());
            expect(callsTo("select_object")[0].pieces).toEqual([{ point: { x: 0.5, y: 0.5 }, subtract: false, size: null }]);
            // Nothing is selected until it is clicked.
            expect(useSmartSelectStore.getState().pieces).toEqual([]);
            const plain = preview()!.getAttribute("stroke");

            fireEvent.pointerMove(svg, { ...at(31.6, 44), pointerId: 1, shiftKey: true });
            await waitFor(() => expect(preview()!.getAttribute("stroke")).not.toBe(plain));

            fireEvent.pointerLeave(svg);
            expect(preview()).toBeNull();
        });

        it("once something is selected, shows the preview only while Shift or Alt is held", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, at, click } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            const preview = () => svg.querySelector("[data-testid='smart-preview']");

            click(31.5, 44);
            await waitFor(() => expect(selection(svg)).not.toBeNull());
            fireEvent.pointerMove(svg, { ...at(20, 30), pointerId: 1 });
            await waitFor(() => expect(useSmartSelectStore.getState().hover?.point).toEqual({ x: 20, y: 30 }));
            expect(preview()).toBeNull();

            fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
            await waitFor(() => expect(preview()).not.toBeNull());
            fireEvent.keyUp(window, { key: "Shift" });
            await waitFor(() => expect(preview()).toBeNull());
            fireEvent.keyDown(window, { key: "Alt", altKey: true });
            await waitFor(() => expect(preview()).not.toBeNull());
            fireEvent.keyUp(window, { key: "Alt" });
            await waitFor(() => expect(preview()).toBeNull());
        });

        it("cuts the selection out of the area under it with Delete, as one undo step", async () => {
            // A selection over the left half of the square, 7 to 12 mm across.
            const HALF: SmartSelection = {
                ...SQUARE,
                rings: [[
                    { x: 50, y: 50, handleIn: null, handleOut: null, smooth: false },
                    { x: 150, y: 50, handleIn: null, handleOut: null, smooth: false },
                    { x: 150, y: 250, handleIn: null, handleOut: null, smooth: false },
                    { x: 50, y: 250, handleIn: null, handleOut: null, smooth: false },
                ]],
            };
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, click } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            click(12, 12);
            await waitFor(() => expect(selection(svg)).not.toBeNull());
            await waitFor(() => expect(useSmartSelectStore.getState().busy).toBe(false));
            fireEvent.keyDown(svg, { key: "Enter" });
            const made = store().shapes[0] as AreaShape;
            expect(made.name).toBe("Area 1");

            invoke.mockImplementation(async (command: string) => (command === "select_object" ? HALF : true));
            click(9, 12);
            await waitFor(() => expect(screen.getByRole("button", { name: /Cut from Area 1/ }).hasAttribute("disabled")).toBe(false));
            fireEvent.keyDown(svg, { key: "Delete" });
            await waitFor(() => expect((store().shapes[0] as AreaShape).rings[0]).not.toEqual(made.rings[0]));
            // The cut asked for the selection grown past its edge.
            expect(callsTo("select_object").at(-1)!.edges.grow).toBeGreaterThan(0);
            const left = store().shapes[0] as AreaShape;
            expect(left.id).toBe(made.id);
            const xs = left.rings[0].map((v) => v.x);
            expect(Math.min(...xs)).toBeCloseTo(12);
            expect(Math.max(...xs)).toBeCloseTo(17);
            expect(store().selectedId).toBe(made.id);
            expect(useSmartSelectStore.getState().pieces).toEqual([]);

            fireEvent.keyDown(svg, { key: "z", ctrlKey: true });
            expect((store().shapes[0] as AreaShape).rings).toEqual(made.rings);
        });

        it("counts a click that wobbles a little, as a hand does", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, at } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            const { scale } = viewOf(svg);
            // Eight screen pixels between press and release.
            fireEvent.pointerDown(svg, { ...at(20, 20), button: 0, pointerId: 1, altKey: false, shiftKey: true });
            fireEvent.pointerMove(svg, { ...at(20 + 8 / scale, 20), pointerId: 1, shiftKey: true });
            fireEvent.pointerUp(svg, { ...at(20 + 8 / scale, 20), button: 0, pointerId: 1, shiftKey: true });
            expect(useSmartSelectStore.getState().pieces).toHaveLength(1);
        });

        it("cuts the object Alt-clicked out of the area under it when nothing is selected", async () => {
            // The object under the pointer: the left half of the area, 7 to 12 mm across.
            const HALF: SmartSelection = {
                ...SQUARE,
                rings: [[
                    { x: 50, y: 50, handleIn: null, handleOut: null, smooth: false },
                    { x: 150, y: 50, handleIn: null, handleOut: null, smooth: false },
                    { x: 150, y: 250, handleIn: null, handleOut: null, smooth: false },
                    { x: 50, y: 250, handleIn: null, handleOut: null, smooth: false },
                ]],
            };
            const square = [{ x: 7, y: 7 }, { x: 17, y: 7 }, { x: 17, y: 17 }, { x: 7, y: 17 }];
            const area = { ...createArea(square, []), name: "Area 1" };
            act(() => store().commit(() => [area]));
            act(() => store().setImage({ kind: "path", path: PATH }));
            invoke.mockImplementation(async (command: string) => {
                if (command === "select_object") return HALF;
                return true;
            });
            const { svg, at } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            const preview = () => svg.querySelector("[data-testid='smart-preview']");

            // Over the area with Alt held: the red preview of what goes.
            fireEvent.pointerMove(svg, { ...at(9, 12), pointerId: 1, altKey: true });
            await waitFor(() => expect(preview()).not.toBeNull());
            fireEvent.pointerDown(svg, { ...at(9, 12), button: 0, pointerId: 1, altKey: true });
            fireEvent.pointerUp(svg, { ...at(9, 12), button: 0, pointerId: 1, altKey: true });
            await waitFor(() => expect((store().shapes[0] as AreaShape).rings[0]).not.toEqual(area.rings[0]));
            const xs = (store().shapes[0] as AreaShape).rings[0].map((v) => v.x);
            expect(Math.min(...xs)).toBeGreaterThan(11.9);
            expect(useSmartSelectStore.getState().pieces).toEqual([]);
        });

        it("takes back the last click with Backspace", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, click } = setup();
            useTool("smart");
            await waitFor(() => expect(callsTo("prepare_object_select")).toHaveLength(1));
            click(10, 10);
            click(20, 10, { shiftKey: true });
            expect(useSmartSelectStore.getState().pieces).toHaveLength(2);
            fireEvent.keyDown(svg, { key: "Backspace" });
            expect(useSmartSelectStore.getState().pieces).toHaveLength(1);
        });

        it("swaps to the wand with W again, and Escape clears the selection, then stops", async () => {
            act(() => store().setImage({ kind: "path", path: PATH }));
            const { svg, click } = setup();
            fireEvent.keyDown(svg, { key: "w" });
            fireEvent.keyDown(svg, { key: "w" });
            expect(useSmartSelectStore.getState().mode).toBe("colour");
            click(31.5, 44);
            await waitFor(() => expect(selection(svg)).not.toBeNull());
            expect(callsTo("select_colour")[0]).toMatchObject({ path: PATH, tolerance: 32, contiguous: true });

            fireEvent.keyDown(svg, { key: "Escape" });
            expect(selection(svg)).toBeNull();
            expect(store().tool).toBe("smart");
            fireEvent.keyDown(svg, { key: "Escape" });
            expect(store().tool).toBe("select");
        });
    });
});

