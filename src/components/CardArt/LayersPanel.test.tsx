// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { HeroUIProvider } from "@heroui/react";
import { act, cleanup, fireEvent, render as renderPlain, screen, waitFor, within } from "@testing-library/react";
import { CardArtCanvas } from "./CardArtCanvas";
import { LayersPanel } from "./LayersPanel";
import { useCardArtStore } from "../../stores/cardArtStore";
import type { AreaShape, LineShape, Shape } from "../../utils/cardArt/types";

const store = () => useCardArtStore.getState();
/** Rendered as the app is, without HeroUI's animations, which happy-dom cannot run. */
const render = (ui: ReactNode) => renderPlain(<HeroUIProvider disableAnimation>{ui}</HeroUIProvider>);
const line = (id: string, group?: string): LineShape => ({
    id: `line-${id}`, kind: "line", name: `Line ${id}`, group, closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
const area = (id: string): AreaShape => ({
    id: `area-${id}`, kind: "area", name: `Area ${id}`, outline: false, fill: { type: "none", params: {} },
    rings: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]],
});
const name = (text: string) => screen.getByRole("button", { name: text });

describe("LayersPanel", () => {
    beforeEach(() => {
        store().reset();
        const shapes: Shape[] = [area("1"), area("2"), line("1"), line("t1", "Text 1"), line("t2", "Text 1")];
        act(() => store().commit(() => shapes));
    });
    afterEach(cleanup);

    it("lists lines then areas, top first, with traced text folded into its group", () => {
        render(<LayersPanel />);
        const lines = screen.getByRole("group", { name: "Lines" });
        const areas = screen.getByRole("group", { name: "Areas" });
        expect(within(lines).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Text 12", "Line 1"]);
        expect(within(areas).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Area 2", "Area 1"]);

        fireEvent.click(screen.getByRole("button", { name: "Unfold Text 1" }));
        expect(within(lines).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Text 12", "Line t2", "Line t1", "Line 1"]);
    });

    it("hides and shows a shape, a group, or all the lines at once, each one undo step", () => {
        render(<LayersPanel />);
        fireEvent.click(screen.getByRole("button", { name: "Hide Area 1" }));
        expect(store().shapes.find((shape) => shape.id === "area-1")?.hidden).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Show Area 1" }));
        expect(store().shapes.every((shape) => !shape.hidden)).toBe(true);

        fireEvent.click(screen.getByRole("button", { name: "Hide Text 1" }));
        expect(store().shapes.filter((shape) => shape.hidden).map((shape) => shape.id)).toEqual(["line-t1", "line-t2"]);

        fireEvent.click(screen.getByRole("button", { name: "Hide all lines" }));
        expect(store().shapes.filter((shape) => shape.hidden).map((shape) => shape.id)).toEqual(["line-1", "line-t1", "line-t2"]);
        fireEvent.click(screen.getByRole("button", { name: "Show all lines" }));
        expect(store().shapes.filter((shape) => shape.hidden)).toEqual([]);

        act(() => store().undo());
        expect(store().shapes.filter((shape) => shape.hidden)).toHaveLength(3);
    });

    it("selects with a click, adds with Ctrl, takes in a run with Shift, and a group as one", () => {
        render(<LayersPanel />);
        fireEvent.click(name("Area 2"));
        expect(store().selectedIds).toEqual(["area-2"]);
        fireEvent.click(name("Area 1"), { ctrlKey: true });
        expect(store().selectedIds).toEqual(["area-2", "area-1"]);
        fireEvent.click(name("Area 1"), { ctrlKey: true });
        expect(store().selectedIds).toEqual(["area-2"]);

        // Line 1 down to Area 1: the areas listed between come too.
        fireEvent.click(name("Line 1"));
        fireEvent.click(name("Area 1"), { shiftKey: true });
        expect(store().selectedIds).toEqual(["line-1", "area-2", "area-1"]);

        fireEvent.click(name("Text 1"));
        expect(store().selectedIds).toEqual(["line-t2", "line-t1"]);
    });

    it("deletes, copies and pastes the shapes picked out while the list has focus", () => {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
        render(<><CardArtCanvas /><LayersPanel /></>);
        const row = name("Area 1");
        fireEvent.click(row);
        row.focus();
        fireEvent.keyDown(row, { key: "c", ctrlKey: true });
        fireEvent.keyDown(row, { key: "Delete" });
        expect(store().shapes.map((shape) => shape.id)).not.toContain("area-1");
        fireEvent.keyDown(document.body, { key: "v", ctrlKey: true });
        expect(store().shapes.map((shape) => shape.name)).toContain("Area 3");
    });

    it("renames a shape, or a group, on a double-click", () => {
        render(<LayersPanel />);
        fireEvent.doubleClick(name("Area 1"));
        const input = screen.getByRole("textbox", { name: "Rename Area 1" });
        fireEvent.change(input, { target: { value: "Sky" } });
        fireEvent.keyDown(input, { key: "Enter" });
        expect(store().shapes[0].name).toBe("Sky");

        fireEvent.doubleClick(name("Text 1"));
        const group = screen.getByRole("textbox", { name: "Rename Text 1" });
        fireEvent.change(group, { target: { value: "Title" } });
        fireEvent.keyDown(group, { key: "Enter" });
        expect(store().shapes.filter((shape) => shape.group === "Title")).toHaveLength(2);

        // Escape leaves the name as it was.
        fireEvent.doubleClick(name("Area 2"));
        fireEvent.keyDown(screen.getByRole("textbox", { name: "Rename Area 2" }), { key: "Escape" });
        expect(store().shapes[1].name).toBe("Area 2");
    });

    describe("layer tools", () => {
        const square = (id: string, x0: number, side: number): AreaShape => ({
            ...area(id),
            rings: [[{ x: x0, y: x0 }, { x: x0 + side, y: x0 }, { x: x0 + side, y: x0 + side }, { x: x0, y: x0 + side }]],
        });
        const tool = (label: string) => within(screen.getByRole("toolbar", { name: "Layer tools" })).getByRole("button", { name: label });

        beforeEach(() => {
            store().reset();
            act(() => store().commit(() => [square("low", 0, 10), square("high", 5, 10), square("far", 50, 5)]));
        });

        it("combines areas only with two or more selected, into the bottom one", async () => {
            render(<LayersPanel />);
            expect(tool("Unite").hasAttribute("disabled")).toBe(true);
            act(() => store().selectShapes(["area-low", "area-high"]));
            fireEvent.click(tool("Unite"));
            await waitFor(() => expect(store().shapes).toHaveLength(2));
            expect(store().shapes[0]).toMatchObject({ id: "area-low", name: "Area low" });
            expect((store().shapes[0] as AreaShape).rings[0]).toHaveLength(8);
            expect(store().selectedId).toBe("area-low");
            act(() => store().undo());
            expect(store().shapes).toHaveLength(3);
        });

        it("cuts a hole with Subtract, and says so when Intersect would leave nothing", async () => {
            render(<LayersPanel />);
            act(() => store().selectShapes(["area-low", "area-far"]));
            fireEvent.click(tool("Intersect"));
            expect(await screen.findByRole("status")).toHaveProperty("textContent", "Nothing would be left: the areas do not all overlap.");
            expect(store().shapes).toHaveLength(3);

            act(() => store().commit((list) => [...list, square("inner", 2, 3)]));
            act(() => store().selectShapes(["area-low", "area-inner"]));
            fireEvent.click(tool("Subtract"));
            await waitFor(() => expect((store().shapes.find((shape) => shape.id === "area-low") as AreaShape).rings).toHaveLength(2));
            expect(store().shapes.some((shape) => shape.id === "area-inner")).toBe(false);
        });

        it("duplicates, steps, groups and ungroups the selected shapes, from the tools and the keys", () => {
            globalThis.ResizeObserver = class {
                observe() {}
                unobserve() {}
                disconnect() {}
            } as unknown as typeof ResizeObserver;
            render(<><CardArtCanvas /><LayersPanel /></>);
            act(() => store().select("area-low"));
            fireEvent.click(tool("Duplicate"));
            expect(store().shapes.map((shape) => shape.name)).toEqual(["Area low", "Area low 1", "Area high", "Area far"]);
            const copy = store().selectedId!;

            fireEvent.keyDown(document.body, { key: "]", code: "BracketRight", ctrlKey: true });
            expect(store().shapes.map((shape) => shape.name)).toEqual(["Area low", "Area high", "Area low 1", "Area far"]);
            fireEvent.click(tool("Down a step"));
            expect(store().shapes[1].id).toBe(copy);

            act(() => store().selectShapes(["area-low", "area-high"]));
            fireEvent.keyDown(document.body, { key: "g", ctrlKey: true });
            expect(store().shapes.filter((shape) => shape.group === "Group 1")).toHaveLength(2);
            fireEvent.click(tool("Ungroup"));
            expect(store().shapes.every((shape) => !shape.group)).toBe(true);
            fireEvent.keyDown(document.body, { key: "d", ctrlKey: true });
            expect(store().shapes).toHaveLength(6);
        });
    });
});
