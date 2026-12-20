// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { CardArtSidebar } from "./CardArtSidebar";
import { useCardArtStore } from "../../stores/cardArtStore";
import { AREA_COLOURS } from "../../utils/cardArt/shapes";
import type { AreaShape, LineShape } from "../../utils/cardArt/types";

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

    it("shows the selected shape's settings", () => {
        renderSidebar();
        expect(screen.getByDisplayValue("Frame")).toBeTruthy();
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

    it("offers a choice of tile for the polygon fill, and sliders for the rest", () => {
        act(() => store().commit((list) => list.map((shape) => (
            shape.kind === "area" ? { ...shape, fill: { type: "polygon", params: {} } } : shape
        ))));
        renderSidebar();
        expect(screen.getAllByText("Hexagons").length).toBeGreaterThan(0);
        expect(screen.getByText("Size")).toBeTruthy();
        expect(screen.queryByText("Line spacing")).toBeNull();
    });

    it("shows a setting only for the style it belongs to: the gap between staves", () => {
        const music = (style: number) => act(() => store().commit((list) => list.map((shape) => (
            shape.kind === "area" ? { ...shape, fill: { type: "music", params: { style } } } : shape
        ))));
        music(0);
        const { unmount } = renderSidebar();
        expect(screen.getByText("Staff gap")).toBeTruthy();
        unmount();
        music(1);
        renderSidebar();
        expect(screen.queryByText("Staff gap")).toBeNull();
        expect(screen.getByText("Wave")).toBeTruthy();
    });

    it("brings the selected area to the front, and sends it to the back", () => {
        const other: AreaShape = { ...frame, id: "other", name: "Other" };
        act(() => store().commit((list) => [...list, other]));
        renderSidebar();
        // Under the other area, so it can come forward but not go back.
        expect(screen.getByText("Send to back").closest("button")!.hasAttribute("disabled")).toBe(true);
        fireEvent.click(screen.getByText("Bring to front"));
        expect(store().shapes.map((shape) => shape.id)).toEqual(["other", "frame"]);
        fireEvent.click(screen.getByText("Send to back"));
        expect(store().shapes.map((shape) => shape.id)).toEqual(["frame", "other"]);
    });

    it("cannot save an image before the card has one", () => {
        renderSidebar();
        expect(screen.getByText("Save Image").closest("button")!.hasAttribute("disabled")).toBe(true);
    });

    it("hides the selected shape", () => {
        renderSidebar();
        fireEvent.click(screen.getByText("Hide"));
        expect(store().shapes[0].hidden).toBe(true);
        expect(store().selectedIds).toEqual([]);
    });

    it("shows an area in the colour picked for it", () => {
        renderSidebar();
        const swatches = screen.getAllByRole("radio");
        expect(swatches.filter((swatch) => swatch.getAttribute("aria-checked") === "true")).toHaveLength(1);
        fireEvent.click(swatches[3]);
        expect(swatches[3].getAttribute("aria-label")).toBe("violet");
        expect(store().shapes[0]).toMatchObject({ colour: AREA_COLOURS[3] });
    });

    it("lists a DXF file for each colour of area, and one for the lines", () => {
        const line: LineShape = { id: "l", kind: "line", name: "Line 1", points: [{ x: 5, y: 5 }, { x: 9, y: 9 }], closed: false };
        act(() => store().commit(() => [
            { ...frame, colour: AREA_COLOURS[0] },
            { ...frame, id: "a2", name: "A2", colour: AREA_COLOURS[1] },
            line,
            { ...frame, id: "a3", name: "A3", colour: AREA_COLOURS[0] },
        ]));
        renderSidebar();
        const files = within(screen.getByRole("list", { name: "DXF files" })).getAllByRole("listitem");
        expect(files.map((file) => file.textContent)).toEqual([
            "card-art - cyan.dxf2 areas",
            "card-art - orange.dxf1 area",
            "card-art - lines.dxf1 line",
        ]);
        expect(screen.getByText("Save DXFs")).toBeTruthy();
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

    it("makes the background round the selected areas, and hides them together", () => {
        const inner: AreaShape = {
            ...frame,
            id: "inner",
            name: "Inner",
            rings: [[{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }, { x: 20, y: 30 }]],
        };
        const tower: AreaShape = { ...inner, id: "tower", name: "Tower", rings: [[{ x: 40, y: 40 }, { x: 50, y: 40 }, { x: 50, y: 50 }]] };
        act(() => {
            store().commit(() => [inner, tower]);
            store().selectShapes(["inner", "tower"]);
        });
        renderSidebar();
        fireEvent.click(screen.getByText("Background"));
        const background = store().shapes[0];
        expect(background).toMatchObject({ kind: "area", name: "Background 1" });
        expect(background.kind === "area" && background.rings).toHaveLength(3);
        expect(store().selectedIds).toEqual([background.id]);

        act(() => store().selectShapes(["inner", "tower"]));
        fireEvent.click(screen.getByText("Hide"));
        expect(store().shapes.filter((shape) => shape.hidden).map((shape) => shape.id)).toEqual(["inner", "tower"]);
    });
});
