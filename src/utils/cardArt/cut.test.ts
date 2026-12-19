// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { cutAreas, cutRings, cutTargets, withCuts } from "./cut";
import { createArea } from "./shapes";
import type { AreaShape, Vertex } from "./types";

/** A rectangle's corners, clockwise from the top-left. */
function rect(x0: number, y0: number, x1: number, y1: number): Vertex[] {
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** A circle of four smooth anchors, as the pen tool draws one. */
function circle(cx: number, cy: number, r: number): Vertex[] {
    const k = 0.5523 * r;
    return [
        { x: cx, y: cy - r, handleIn: { x: -k, y: 0 }, handleOut: { x: k, y: 0 }, smooth: true },
        { x: cx + r, y: cy, handleIn: { x: 0, y: -k }, handleOut: { x: 0, y: k }, smooth: true },
        { x: cx, y: cy + r, handleIn: { x: k, y: 0 }, handleOut: { x: -k, y: 0 }, smooth: true },
        { x: cx - r, y: cy, handleIn: { x: 0, y: k }, handleOut: { x: 0, y: -k }, smooth: true },
    ];
}

/** The area a ring of straight edges encloses. */
function polygonArea(ring: Vertex[]): number {
    let sum = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
}

function area(rings: Vertex[][], name = "Area 1"): AreaShape {
    return { ...createArea(rings[0], []), name, rings };
}

describe("cutRings", () => {
    it("takes away what the cut covers, leaving the rest", async () => {
        const left = await cutRings([rect(0, 0, 20, 20)], [rect(10, -5, 30, 25)]);
        expect(left).toHaveLength(1);
        expect(left[0]).toHaveLength(4);
        expect(polygonArea(left[0])).toBeCloseTo(200);
        expect(Math.max(...left[0].map((v) => v.x))).toBeCloseTo(10);
    });

    it("keeps the curves the cut does not reach exactly as they were", async () => {
        const round = circle(20, 20, 10);
        // The right third of the circle cut away.
        const left = await cutRings([round], [rect(25, 0, 40, 40)]);
        expect(left).toHaveLength(1);
        const ring = left[0];
        const kept = ring.find((v) => v.x === 10 && v.y === 20);
        expect(kept).toEqual(round[3]);
        const top = ring.find((v) => v.x === 20 && v.y === 10);
        expect(top?.smooth).toBe(true);
        // Where the cut crosses the edge: corners, on the line x = 25.
        const crossings = ring.filter((v) => Math.abs(v.x - 25) < 1e-6);
        expect(crossings).toHaveLength(2);
        expect(crossings.every((v) => !v.smooth)).toBe(true);
        // The anchor on the right went with the part cut away.
        expect(ring.some((v) => v.x === 30)).toBe(false);
    });

    it("cuts a hole where the cut is inside the area, the outside first", async () => {
        const left = await cutRings([rect(0, 0, 30, 30)], [rect(10, 10, 20, 20)]);
        expect(left).toHaveLength(2);
        expect(polygonArea(left[0])).toBeCloseTo(900);
        expect(polygonArea(left[1])).toBeCloseTo(100);
    });

    it("takes even-odd cuts as they are filled: a ring cut leaves its middle", async () => {
        const left = await cutRings([rect(0, 0, 30, 30)], [rect(5, 5, 25, 25), rect(10, 10, 20, 20)]);
        const areas = left.map(polygonArea).sort((a, b) => b - a);
        // The frame round the cut, its hole, and the island in the middle.
        expect(areas).toHaveLength(3);
        expect(areas[0]).toBeCloseTo(900);
        expect(areas[1]).toBeCloseTo(400);
        expect(areas[2]).toBeCloseTo(100);
    });

    it("leaves nothing of an area cut away entirely, nor slivers too thin to draw", async () => {
        expect(await cutRings([rect(0, 0, 20, 20)], [rect(-1, -1, 21, 21)])).toEqual([]);
        // A strip five hundredths of a millimetre wide is left along the left edge.
        expect(await cutRings([rect(0, 0, 20, 20)], [rect(0.05, -1, 21, 21)])).toEqual([]);
        // A millimetre is kept.
        expect(await cutRings([rect(0, 0, 20, 20)], [rect(1, -1, 21, 21)])).toHaveLength(1);
    });
});

describe("cutAreas and withCuts", () => {
    it("cuts only the areas given, and drops those cut away entirely", async () => {
        const a = area([rect(0, 0, 20, 20)], "A");
        const b = area([rect(30, 0, 50, 20)], "B");
        const c = area([rect(0, 30, 20, 50)], "C");
        const shapes = withCuts([a, b, c], await cutAreas([a, b], [rect(10, -5, 55, 25)]));
        expect(shapes.map((shape) => shape.name)).toEqual(["A", "C"]);
        expect(polygonArea((shapes[0] as AreaShape).rings[0])).toBeCloseTo(200);
        expect(shapes[0]).toMatchObject({ id: a.id, fill: a.fill });
        expect(shapes[1]).toBe(c);
    });
});

describe("cutTargets", () => {
    const low = area([rect(0, 0, 40, 40)], "Low");
    const high = area([rect(10, 10, 30, 30)], "High");
    const apart = area([rect(50, 50, 60, 60)], "Apart");
    const shapes = [low, high, apart];
    const over = [rect(15, 15, 25, 25)];

    it("takes the selected areas the selection is over", async () => {
        expect(cutTargets(shapes, [low.id], over)).toEqual([low]);
        expect(cutTargets(shapes, [low.id, high.id], over)).toEqual([low, high]);
    });

    it("takes the area on top under it when it is over none of the selected ones", async () => {
        expect(cutTargets(shapes, [], over)).toEqual([high]);
        expect(cutTargets(shapes, [apart.id], over)).toEqual([high]);
        expect(cutTargets([low, { ...high, hidden: true }], [], over)).toEqual([low]);
    });

    it("takes nothing with nothing under the selection", async () => {
        expect(cutTargets(shapes, [], [rect(70, 70, 80, 80)])).toEqual([]);
        expect(cutTargets(shapes, [low.id], [])).toEqual([]);
    });
});
