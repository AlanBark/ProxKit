import { describe, expect, it } from "vitest";
import { pointInRings } from "./geometry";
import { clipToRegion, regionOf, visibleRegion, regionRings } from "./regions";
import type { AreaShape, Point } from "./types";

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
