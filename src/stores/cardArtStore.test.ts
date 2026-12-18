import { beforeEach, describe, expect, it } from "vitest";
import { useCardArtStore } from "./cardArtStore";
import type { LineShape, Shape } from "../utils/cardArt/types";

function line(id: string, x = 0): LineShape {
    return { id, kind: "line", name: id, points: [{ x, y: 0 }, { x: x + 1, y: 1 }], closed: false };
}

const store = () => useCardArtStore.getState();
const ids = () => store().shapes.map((s) => s.id);
const add = (shape: Shape) => store().commit((list) => [...list, shape]);
const moveTo = (id: string, x: number) => (list: Shape[]) => list.map((s) => (s.id === id ? line(id, x) : s));

describe("card art history", () => {
    beforeEach(() => store().reset());

    it("undoes and redoes committed changes", () => {
        add(line("a"));
        add(line("b"));
        store().undo();
        expect(ids()).toEqual(["a"]);
        store().redo();
        expect(ids()).toEqual(["a", "b"]);
    });

    it("drops the redo stack when something new happens", () => {
        add(line("a"));
        store().undo();
        add(line("b"));
        store().redo();
        expect(ids()).toEqual(["b"]);
    });

    it("records a whole drag as one step", () => {
        add(line("a"));
        store().preview(moveTo("a", 1));
        store().preview(moveTo("a", 2));
        store().preview(moveTo("a", 3));
        store().endPreview();
        expect(store().shapes[0]).toMatchObject({ points: [{ x: 3 }, { x: 4 }] });

        store().undo();
        expect(store().shapes[0]).toMatchObject({ points: [{ x: 0 }, { x: 1 }] });
        expect(store().past).toHaveLength(1);
    });

    it("ends an unfinished drag before undoing, rather than losing it", () => {
        add(line("a"));
        store().preview(moveTo("a", 5));
        store().undo();
        expect(store().shapes[0]).toMatchObject({ points: [{ x: 0 }, { x: 1 }] });
        store().redo();
        expect(store().shapes[0]).toMatchObject({ points: [{ x: 5 }, { x: 6 }] });
    });

    it("ignores changes that change nothing", () => {
        add(line("a"));
        store().commit((list) => list);
        store().endPreview();
        expect(store().past).toHaveLength(1);
    });

    it("clears the selection when its shape is undone away", () => {
        add(line("a"));
        store().select("a");
        store().undo();
        expect(store().selectedId).toBeNull();
        expect(store().selectedIds).toEqual([]);
    });

    it("selects several shapes, with the one-shape selection only when there is one", () => {
        add(line("a"));
        add(line("b"));
        add(line("c"));
        store().selectShapes(["a", "b"]);
        expect(store().selectedIds).toEqual(["a", "b"]);
        expect(store().selectedId).toBeNull();

        store().selectShapes(["b"], "toggle");
        expect(store().selectedIds).toEqual(["a"]);
        expect(store().selectedId).toBe("a");
        store().selectShapes(["c"], "add");
        expect(store().selectedIds).toEqual(["a", "c"]);

        // Removing one keeps the rest selected.
        store().commit((list) => list.filter((shape) => shape.id !== "c"));
        expect(store().selectedIds).toEqual(["a"]);
        expect(store().selectedId).toBe("a");
    });

    it("starts a loaded project with no history", () => {
        add(line("a"));
        store().load("C:/projects/x.cardart", {
            image: null,
            missingImage: null,
            bleed: 0,
            includeCardOutline: false,
            shapes: [line("z")],
        });
        expect(store().past).toHaveLength(0);
        expect(store().projectPath).toBe("C:/projects/x.cardart");
        expect(ids()).toEqual(["z"]);
    });
});

describe("stacking", () => {
    beforeEach(() => store().reset());

    it("brings the selected shapes to the front or sends them to the back, in their order, as one step", () => {
        for (const id of ["a", "b", "c", "d"]) add(line(id));
        store().selectShapes(["b", "c"]);
        store().arrange("front");
        expect(ids()).toEqual(["a", "d", "b", "c"]);
        store().arrange("back");
        expect(ids()).toEqual(["b", "c", "a", "d"]);
        store().undo();
        expect(ids()).toEqual(["a", "d", "b", "c"]);
    });

    it("records nothing when the shapes are already there", () => {
        for (const id of ["a", "b"]) add(line(id));
        store().select("b");
        const before = store().past.length;
        store().arrange("front");
        expect(store().past.length).toBe(before);
    });
});
