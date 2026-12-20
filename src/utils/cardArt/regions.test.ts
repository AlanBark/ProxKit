import { describe, expect, it } from "vitest";
import { pointInRings } from "./geometry";
import { boxRings, clipToRegion, regionOf, shapesInBox, visibleRegion, regionRings } from "./regions";
import type { AreaShape, LineShape, Point } from "./types";

/** A small seeded generator, so the shapes are the same every run. */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

/** A lumpy closed shape round a centre. */
function blob(rand: () => number, cx: number, cy: number, radius: number, sides: number): Point[] {
    return Array.from({ length: sides }, (_, i) => {
        const angle = (2 * Math.PI * i) / sides;
        const r = radius * (0.6 + 0.6 * rand());
        return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
    });
}

/** How much of the paths lies inside the rings (even-odd) - and outside them - by sampling along them. */
function measure(paths: Point[][], rings: Point[][], step: number): { inside: number; outside: number } {
    let inside = 0;
    let outside = 0;
    for (const path of paths) {
        for (let i = 0; i + 1 < path.length; i++) {
            const a = path[i];
            const b = path[i + 1];
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            const n = Math.max(1, Math.ceil(length / step));
            for (let k = 0; k < n; k++) {
                const t = (k + 0.5) / n;
                if (pointInRings({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, rings)) inside += length / n;
                else outside += length / n;
            }
        }
    }
    return { inside, outside };
}

describe("clipToRegion", () => {
    it("keeps exactly the parts of the paths inside the region, holes and all", () => {
        const rand = random(7);
        for (let trial = 0; trial < 60; trial++) {
            const rings = [blob(rand, 30, 40, 15, 3 + Math.floor(rand() * 30))];
            if (rand() < 0.5) rings.push(blob(rand, 30, 40, 5, 3 + Math.floor(rand() * 6)));
            // Wandering paths, some with short steps and some long, some closed.
            const paths = Array.from({ length: 30 }, () => {
                const path: Point[] = [];
                let x = 5 + 50 * rand();
                let y = 10 + 60 * rand();
                const reach = rand() < 0.5 ? 0.6 : 8;
                const points = 2 + Math.floor(rand() * 60);
                for (let j = 0; j < points; j++) {
                    path.push({ x, y });
                    x += (rand() - 0.5) * reach;
                    y += (rand() - 0.5) * reach;
                }
                return rand() < 0.3 ? [...path, path[0]] : path;
            });

            const clipped = clipToRegion(paths, regionOf(rings));
            const kept = measure(clipped, rings, 0.05);
            const wanted = measure(paths, rings, 0.01).inside;
            // Nothing outside, bar what sits on the edge to the micron.
            expect(kept.outside).toBeLessThan(0.01);
            // All of what is inside, bar scraps too short to draw.
            expect(Math.abs(kept.inside - wanted)).toBeLessThan(0.002 * wanted + 0.2);
        }
    });

    it("joins a path back up where it was cut into pieces to clip, so the pen does not lift", () => {
        // A long line along a narrow strip, near its edges the whole way.
        const strip: Point[] = [{ x: 5, y: 10 }, { x: 55, y: 10 }, { x: 55, y: 11 }, { x: 5, y: 11 }];
        const line = Array.from({ length: 200 }, (_, i) => ({ x: 6 + i * 0.24, y: 10.5 }));
        expect(clipToRegion([line], regionOf([strip]))).toHaveLength(1);
    });
});

describe("visibleRegion", () => {
    const square = (x: number, y: number, size: number): AreaShape => ({
        id: `${x},${y}`,
        kind: "area",
        name: "A",
        rings: [[{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }]],
        fill: { type: "hatch", params: {} },
        outline: true,
    });

    it("is the area on the card less the areas on top of it", () => {
        const rings = regionRings(visibleRegion(square(-10, 10, 40), [square(10, 20, 5), square(20, 20, 5)]));
        expect(pointInRings({ x: 5, y: 15 }, rings)).toBe(true);
        // Off the card.
        expect(pointInRings({ x: -5, y: 15 }, rings)).toBe(false);
        // Under the areas on top.
        expect(pointInRings({ x: 12, y: 22 }, rings)).toBe(false);
        expect(pointInRings({ x: 22, y: 22 }, rings)).toBe(false);
    });

    it("leaves nothing of an area wholly covered", () => {
        expect(visibleRegion(square(10, 10, 5), [square(5, 5, 20)])).toEqual([]);
    });
});

describe("boxRings", () => {
    const area = (rings: Point[][]) => rings.reduce((sum, ring) => {
        let twice = 0;
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            twice += a.x * b.y - b.x * a.y;
        }
        return sum + twice / 2;
    }, 0);

    it("adds boxes together and takes them away, in turn", () => {
        const joined = boxRings([
            { a: { x: 0, y: 0 }, b: { x: 10, y: 10 }, subtract: false },
            { a: { x: 15, y: 5 }, b: { x: 5, y: 15 }, subtract: false },
        ]);
        expect(joined).toHaveLength(1);
        expect(joined[0]).toHaveLength(8);
        expect(Math.abs(area(joined))).toBeCloseTo(175);

        const holed = boxRings([
            { a: { x: 0, y: 0 }, b: { x: 30, y: 30 }, subtract: false },
            { a: { x: 10, y: 10 }, b: { x: 20, y: 20 }, subtract: true },
        ]);
        expect(holed).toHaveLength(2);
        // Holes run the other way round, so the areas sum to what is covered.
        expect(Math.abs(area(holed))).toBeCloseTo(800);
        // Corners only: a box has no curves.
        expect(holed.flat().every((v) => !("handleIn" in v) && !("handleOut" in v))).toBe(true);
    });

    it("leaves out boxes with nothing inside them", () => {
        expect(boxRings([{ a: { x: 5, y: 5 }, b: { x: 5, y: 20 }, subtract: false }])).toEqual([]);
        expect(boxRings([{ a: { x: 0, y: 0 }, b: { x: 10, y: 10 }, subtract: true }])).toEqual([]);
    });
});

describe("shapesInBox", () => {
    const area = (id: string, x0: number, x1: number): AreaShape => ({
        id, kind: "area", name: id, outline: false, fill: { type: "none", params: {} },
        rings: [[{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 30 }, { x: x0, y: 30 }]],
    });
    const line = (id: string, x0: number, x1: number): LineShape => ({
        id, kind: "line", name: id, closed: false, points: [{ x: x0, y: 10 }, { x: x1, y: 10 }],
    });

    it("takes in every area the box reaches into, but only lines wholly inside it", () => {
        const shapes = [area("big", 0, 40), area("apart", 60, 80), line("inside", 12, 18), line("across", 5, 25)];
        expect(shapesInBox(shapes, { x: 10, y: 5 }, { x: 20, y: 15 })).toEqual(["big", "inside"]);
        // Whichever way round it was dragged.
        expect(shapesInBox(shapes, { x: 70, y: 15 }, { x: 10, y: 5 })).toEqual(["big", "apart", "inside"]);
    });
});
