// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { combinedRings, selectedAreas, stepped, withCombined, withDuplicates, withGroup, withoutGroup } from "./layerActions";
import type { AreaShape, LineShape, Shape, Vertex } from "./types";

const square = (x0: number, y0: number, side: number): Vertex[] => [
    { x: x0, y: y0 }, { x: x0 + side, y: y0 }, { x: x0 + side, y: y0 + side }, { x: x0, y: y0 + side },
];
const area = (id: string, ring: Vertex[]): AreaShape => ({
    id, kind: "area", name: `Area ${id}`, outline: false, fill: { type: "hatch", params: {} }, rings: [ring],
});
const line = (id: string, group?: string): LineShape => ({
    id, kind: "line", name: `Line ${id}`, group, closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});
/** The area rings cover, holes taken off. */
function covered(rings: Vertex[][]): number {
    return rings.reduce((sum, ring) => {
        let twice = 0;
        ring.forEach((a, i) => {
            const b = ring[(i + 1) % ring.length];
            twice += a.x * b.y - b.x * a.y;
        });
        return sum + twice / 2;
    }, 0);
}

describe("combinedRings", () => {
    const low = area("low", square(0, 0, 10));
    const high = area("high", square(5, 5, 10));
    const inner = area("inner", square(2, 2, 3));

    it("adds areas together, keeps where they overlap, or where they do not", async () => {
        const united = await combinedRings([low, high], "unite");
        expect(united).toHaveLength(1);
        expect(Math.abs(covered(united))).toBeCloseTo(175);
        expect(Math.abs(covered(await combinedRings([low, high], "intersect")))).toBeCloseTo(25);
        const excluded = await combinedRings([low, high], "exclude");
        expect(excluded.map((ring) => Math.abs(covered([ring]))).reduce((a, b) => a + b)).toBeCloseTo(150);
    });

    it("cuts the areas on top out of the bottom one, a hole where one is inside it", async () => {
        const cut = await combinedRings([low, high], "subtract");
        expect(Math.abs(covered(cut))).toBeCloseTo(75);
        const holed = await combinedRings([low, inner], "subtract");
        expect(holed).toHaveLength(2);
        expect(Math.abs(covered(holed))).toBeCloseTo(91);
    });

    it("leaves nothing where nothing is kept", async () => {
        expect(await combinedRings([low, area("far", square(50, 50, 5))], "intersect")).toEqual([]);
    });
});

describe("withCombined", () => {
    it("gives the bottom area the result, in its place, and drops the others", () => {
        const shapes: Shape[] = [area("a", square(0, 0, 1)), line("l"), area("b", square(5, 5, 1))];
        const rings = [square(0, 0, 9)];
        const next = withCombined(shapes, new Set(["a", "b"]), "a", rings);
        expect(next.map((shape) => shape.id)).toEqual(["a", "l"]);
        expect(next[0]).toMatchObject({ name: "Area a", rings });
    });
});

describe("selectedAreas", () => {
    it("takes the areas among the ids, bottom first, leaving out lines", () => {
        const shapes: Shape[] = [area("a", square(0, 0, 1)), line("l"), area("b", square(5, 5, 1))];
        expect(selectedAreas(shapes, new Set(["b", "l", "a"])).map((shape) => shape.id)).toEqual(["a", "b"]);
    });
});

describe("withDuplicates", () => {
    it("puts moved copies just above the top one copied", () => {
        const shapes: Shape[] = [line("a"), line("b"), line("c")];
        const result = withDuplicates(shapes, new Set(["a", "b"]), { x: 2, y: 2 });
        expect(result.shapes.map((shape) => shape.name)).toEqual(["Line a", "Line b", "Line a 1", "Line b 1", "Line c"]);
        expect(result.ids).toHaveLength(2);
        expect((result.shapes[2] as LineShape).points[0]).toEqual({ x: 2, y: 2 });
        expect(withDuplicates(shapes, new Set(), { x: 2, y: 2 }).shapes).toBe(shapes);
    });
});

describe("stepped", () => {
    it("moves shapes a step past the next of their own kind, a block as one", () => {
        const shapes: Shape[] = [area("a", square(0, 0, 1)), line("x"), area("b", square(0, 0, 1)), area("c", square(0, 0, 1)), line("y")];
        const ids = (list: Shape[]) => list.map((shape) => shape.id);
        // Up: a goes over b - the line between them is not an area to pass.
        expect(ids(stepped(shapes, new Set(["a"]), 1))).toEqual(["b", "x", "a", "c", "y"]);
        expect(ids(stepped(shapes, new Set(["a", "b"]), 1))).toEqual(["c", "x", "a", "b", "y"]);
        expect(ids(stepped(shapes, new Set(["c"]), -1))).toEqual(["a", "x", "c", "b", "y"]);
        expect(ids(stepped(shapes, new Set(["y"]), -1))).toEqual(["a", "y", "b", "c", "x"]);
        // Already at the top: nothing changes.
        expect(stepped(shapes, new Set(["c"]), 1)).toBe(shapes);
    });
});

describe("withGroup and withoutGroup", () => {
    it("groups shapes under the next free name, and takes them out again", () => {
        const shapes: Shape[] = [line("a", "Group 1"), line("b"), line("c")];
        const { shapes: grouped, name } = withGroup(shapes, new Set(["b", "c"]));
        expect(name).toBe("Group 2");
        expect(grouped.map((shape) => shape.group)).toEqual(["Group 1", "Group 2", "Group 2"]);
        const loose = withoutGroup(grouped, new Set(["a", "b"]));
        expect(loose.map((shape) => shape.group)).toEqual([undefined, undefined, "Group 2"]);
        expect(withoutGroup(loose, new Set(["b"]))).toBe(loose);
    });
});
