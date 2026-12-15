// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { CardArtSidebar } from "./CardArtSidebar";
import { useCardArtStore } from "../../stores/cardArtStore";
import type { AreaShape } from "../../utils/cardArt/types";

const store = () => useCardArtStore.getState();

const frame: AreaShape = {
    id: "frame",
    kind: "area",
    name: "Frame",
    rings: [[{ x: 1, y: 1 }, { x: 62, y: 1 }, { x: 62, y: 87 }, { x: 1, y: 87 }]],
    fill: { type: "hatch", params: { spacing: 1, angle: 45 } },
    outline: true,
};

function spacing(): number {
    const shape = store().shapes[0];
    return shape.kind === "area" ? shape.fill.params.spacing : NaN;
}

function lightness(): number {
    const shape = store().shapes[0];
    return shape.kind === "area" ? shape.adjust?.lightness ?? 0 : NaN;
}

const renderSidebar = () => render(<MemoryRouter><CardArtSidebar saveState={{ kind: "idle" }} /></MemoryRouter>);

describe("CardArtSidebar", () => {
    beforeEach(() => {
        store().reset();
        act(() => {
            store().commit(() => [frame]);
            store().select("frame");
        });
    });
    afterEach(cleanup);

    it("lists the shapes and shows the selected one's settings", () => {
        renderSidebar();
        expect(screen.getAllByText("Frame").length).toBeGreaterThan(0);
        expect(screen.getByText("Line spacing")).toBeTruthy();
        expect(screen.getByText("Lighter")).toBeTruthy();
        expect(screen.getByText("Lighten / darken")).toBeTruthy();
    });

    it("lightens and darkens the card image under the selected area, leaving the pen alone", () => {
        renderSidebar();
        fireEvent.click(screen.getByText("Lighter"));
        expect(lightness()).toBe(10);
        fireEvent.click(screen.getByText("Darker"));
        fireEvent.click(screen.getByText("Darker"));
        expect(lightness()).toBe(-10);
        expect(spacing()).toBe(1);
        // Each press is its own undo step.
        expect(store().past).toHaveLength(4);

        fireEvent.click(screen.getByText("Leave the image as it is"));
        const shape = store().shapes[0];
        expect("adjust" in shape).toBe(false);
    });

    it("makes every point a curve, and every point a corner", () => {
        renderSidebar();
        fireEvent.click(screen.getByText("All curves"));
        const curved = store().shapes[0];
        expect(curved.kind === "area" && curved.rings[0].every((v) => v.smooth)).toBe(true);
        fireEvent.click(screen.getByText("All corners"));
        expect(store().shapes[0]).toEqual(frame);
    });

    it("cannot save an image before the card has one", () => {
        renderSidebar();
        expect(screen.getByText("Save Image").closest("button")!.hasAttribute("disabled")).toBe(true);
    });

    it("hides a shape from the list", () => {
        renderSidebar();
        fireEvent.click(screen.getByLabelText("Hide Frame"));
        expect(store().shapes[0].hidden).toBe(true);
    });

    it("shows how many shapes are selected and deletes them together", () => {
        const second: AreaShape = { ...frame, id: "inner", name: "Inner" };
        act(() => {
            store().commit((list) => [...list, second]);
            store().selectShapes(["frame", "inner"]);
        });
        renderSidebar();
        expect(screen.getByText("2 shapes selected")).toBeTruthy();
        expect(screen.queryByText("Line spacing")).toBeNull();
        fireEvent.click(screen.getByText("Delete 2"));
        expect(store().shapes).toEqual([]);
        expect(store().selectedIds).toEqual([]);
    });

    it("adds to the selection with Shift-click in the list", () => {
        const second: AreaShape = { ...frame, id: "inner", name: "Inner" };
        act(() => store().commit((list) => [...list, second]));
        renderSidebar();
        fireEvent.click(screen.getByText("Inner"), { shiftKey: true });
        expect(store().selectedIds).toEqual(["frame", "inner"]);
        fireEvent.click(screen.getByText("Inner"));
        expect(store().selectedIds).toEqual(["inner"]);
    });
});
