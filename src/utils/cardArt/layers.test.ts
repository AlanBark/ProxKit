import { describe, expect, it } from "vitest";
import { layerRange, layerSections, toggleHidden } from "./layers";
import type { AreaShape, LineShape, Shape } from "./types";

const line = (id: string, group?: string): LineShape => ({
    id, kind: "line", name: id, group, closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
const area = (id: string): AreaShape => ({
    id, kind: "area", name: id, outline: false, fill: { type: "none", params: {} }, rings: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]],
});

describe("layerSections", () => {
    it("lists lines then areas, top of the stack first, a group's shapes together where its top one is", () => {
        const shapes: Shape[] = [area("a1"), line("l1"), line("t1", "Text 1"), area("a2"), line("t2", "Text 1"), line("l2")];
        const [lines, areas] = layerSections(shapes);
        expect(lines.kind).toBe("line");
        expect(lines.items.map((item) => (item.kind === "shape" ? item.shape.id : `group ${item.name}`))).toEqual(["l2", "group Text 1", "l1"]);
        const group = lines.items[1];
        expect(group.kind === "group" && group.shapes.map((shape) => shape.id)).toEqual(["t2", "t1"]);
        expect(lines.shapes.map((shape) => shape.id)).toEqual(["l2", "t2", "t1", "l1"]);
        expect(areas.shapes.map((shape) => shape.id)).toEqual(["a2", "a1"]);
    });
});

describe("layerRange", () => {
    it("takes in everything listed between two shapes, whichever comes first", () => {
        const sections = layerSections([area("a1"), area("a2"), line("l1"), line("l2")]);
        expect(layerRange(sections, "l1", "a2")).toEqual(["l1", "a2"]);
        expect(layerRange(sections, "a1", "l2")).toEqual(["l2", "l1", "a2", "a1"]);
        expect(layerRange(sections, "gone", "a1")).toEqual(["a1"]);
    });
});

describe("toggleHidden", () => {
    it("hides the shapes unless every one is hidden already, then shows them all", () => {
        const shapes: Shape[] = [line("a"), { ...line("b"), hidden: true }, line("c")];
        const hidden = toggleHidden(shapes, new Set(["a", "b"]));
        expect(hidden.map((shape) => !!shape.hidden)).toEqual([true, true, false]);
        expect(hidden[1]).toBe(shapes[1]);
        expect(hidden[2]).toBe(shapes[2]);
        const shown = toggleHidden(hidden, new Set(["a", "b"]));
        expect(shown.map((shape) => "hidden" in shape)).toEqual([false, false, false]);
    });
});
