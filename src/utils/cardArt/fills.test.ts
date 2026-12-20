import { describe, expect, it } from "vitest";
import { circuit, echoes, gears, honeycomb, swirls } from "./fills";
import { curvePath, pointInRings } from "./geometry";
import { CARD_RING } from "./card";
import { PATTERNS, areaFillPaths, defaultFill, tiling } from "./patterns";
import { clipToRegion, regionOf } from "./regions";
import type { Point } from "./types";

const frame: Point[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 50 }, { x: 0, y: 50 }];
const hole: Point[] = [{ x: 15, y: 15 }, { x: 25, y: 15 }, { x: 25, y: 30 }, { x: 15, y: 30 }];
const region = [frame, hole];

/** Distance from `p` to the edges of the rings. */
function toEdge(p: Point, rings: Point[][]): number {
    let best = Infinity;
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
            best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
        }
    }
    return best;
}

/** Every point along the paths inside the region and out of its holes, or on their edge. */
function expectInside(paths: Point[][], rings: Point[][]) {
    for (const path of paths) {
        for (let i = 0; i + 1 < path.length; i++) {
            const mid = { x: (path[i].x + path[i + 1].x) / 2, y: (path[i].y + path[i + 1].y) / 2 };
            for (const p of [path[i], mid]) {
                expect(pointInRings(p, rings) || toEdge(p, rings) < 1e-3).toBe(true);
            }
        }
    }
}

function properCrossing(a: Point[], b: Point[], margin = 1e-6): boolean {
    for (let i = 0; i + 1 < a.length; i++) {
        for (let j = 0; j + 1 < b.length; j++) {
            const p = a[i];
            const r = { x: a[i + 1].x - p.x, y: a[i + 1].y - p.y };
            const q = b[j];
            const s = { x: b[j + 1].x - q.x, y: b[j + 1].y - q.y };
            const den = r.x * s.y - r.y * s.x;
            if (Math.abs(den) < 1e-12) continue;
            const t = ((q.x - p.x) * s.y - (q.y - p.y) * s.x) / den;
            const u = ((q.x - p.x) * r.y - (q.y - p.y) * r.x) / den;
            if (t > margin && t < 1 - margin && u > margin && u < 1 - margin) return true;
        }
    }
    return false;
}

const closedLoop = (path: Point[]) =>
    path.length > 3 && Math.hypot(path[0].x - path[path.length - 1].x, path[0].y - path[path.length - 1].y) < 1e-6;

describe("every new pattern", () => {
    for (const id of ["outline", "polygon", "gears", "swirls", "pcb", "music"]) {
        it(`${id} draws inside the area, out of its holes, the same every time`, () => {
            const area = { id: "a", kind: "area" as const, name: "A", rings: region, fill: defaultFill(id), outline: false };
            const paths = areaFillPaths(area);
            expect(paths.length).toBeGreaterThan(5);
            expectInside(paths, region);
            expect(areaFillPaths(area)).toEqual(paths);
        });
    }

    it("has its settings in the registry, with defaults in range", () => {
        for (const id of ["outline", "polygon", "gears", "swirls", "pcb", "music"]) {
            const pattern = PATTERNS.find((p) => p.id === id)!;
            for (const param of pattern.params) {
                expect(param.defaultValue).toBeGreaterThanOrEqual(param.min);
                expect(param.defaultValue).toBeLessThanOrEqual(param.max);
            }
        }
    });
});

describe("tiling", () => {
    it("draws hexagons with sides a third of their width across flats times root three", () => {
        const side = 3 / Math.sqrt(3);
        const paths = honeycomb([frame], 3, 0);
        let full = 0;
        for (const path of paths) {
            for (let i = 0; i + 1 < path.length; i++) {
                const length = Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
                // Cut to the area on a micron grid.
                expect(length).toBeLessThanOrEqual(side + 2e-3);
                if (Math.abs(length - side) < 2e-3) full++;
            }
        }
        expect(full).toBeGreaterThan(100);
    });

    it("draws squares and triangles as lines right across", () => {
        const angles = (paths: Point[][]) => new Set(paths.map(([a, b]) => {
            const degrees = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
            return Math.round(((degrees % 180) + 180) % 180);
        }));
        expect(angles(tiling([frame], 4, 2, 0))).toEqual(new Set([0, 90]));
        expect(angles(tiling([frame], 3, 2, 0))).toEqual(new Set([0, 60, 120]));
    });
});

describe("gears", () => {
    it("interlocks large and small gears without their outlines crossing, at any angle", () => {
        for (const angle of [0, 30]) {
            const outlines = gears([[{ x: 2, y: 2 }, { x: 61, y: 2 }, { x: 61, y: 86 }, { x: 2, y: 86 }]], 8, angle)
                .filter((path) => closedLoop(path) && path.length > 30);
            expect(outlines.length).toBeGreaterThan(20);
            // Two sizes of gear.
            const radii = new Set(outlines.map((path) => {
                // Its points once each: the last is the first again.
                const points = path.slice(0, -1);
                const c = points.reduce((s, p) => ({ x: s.x + p.x / points.length, y: s.y + p.y / points.length }), { x: 0, y: 0 });
                return Math.round(Math.max(...points.map((p) => Math.hypot(p.x - c.x, p.y - c.y))) * 10);
            }));
            expect(radii.size).toBe(2);
            for (let i = 0; i < outlines.length; i++) {
                for (let j = i + 1; j < outlines.length; j++) expect(properCrossing(outlines[i], outlines[j])).toBe(false);
            }
        }
    });
});

describe("gear teeth", () => {
    const patch: Point[] = [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 40 }];
    const loops = (teeth: number, flank: number) =>
        gears([patch], 8, 0, teeth, flank).filter((path) => closedLoop(path) && path.length > 30);

    it("are as many as asked for on the large gears, about three quarters as many on the small", () => {
        // Five points to a tooth, and the first again to close.
        expect(new Set(loops(12, 10).map((path) => (path.length - 1) / 5))).toEqual(new Set([12, 8]));
        expect(new Set(loops(20, 10).map((path) => (path.length - 1) / 5))).toEqual(new Set([20, 16]));
    });

    it("mesh without the gears' outlines crossing, however many and however angled", () => {
        for (const teeth of [12, 20, 32]) {
            for (const flank of [0, 15, 30]) {
                const outlines = loops(teeth, flank);
                expect(outlines.length).toBeGreaterThan(4);
                for (let i = 0; i < outlines.length; i++) {
                    for (let j = i + 1; j < outlines.length; j++) expect(properCrossing(outlines[i], outlines[j])).toBe(false);
                }
            }
        }
    });

    it("taper from square at 0° to narrow tips as the angle grows", () => {
        /** The width across a large gear's tooth tip: its third and fourth points. */
        const tip = (flank: number) => {
            const [outline] = loops(12, flank).filter((path) => path.length === 61);
            return Math.hypot(outline[3].x - outline[2].x, outline[3].y - outline[2].y);
        };
        expect(tip(0)).toBeGreaterThan(tip(15));
        expect(tip(15)).toBeGreaterThan(tip(30));
    });
});

describe("echoes", () => {
    it("follows the edge inwards a spacing at a time until it closes up", () => {
        const square: Point[] = [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }];
        const rings = echoes([square], 1);
        expect(rings).toHaveLength(4);
        rings.forEach((ring, k) => {
            const xs = ring.map((p) => p.x);
            expect(Math.min(...xs)).toBeCloseTo(11 + k, 3);
            expect(Math.max(...xs)).toBeCloseTo(19 - k, 3);
        });
    });

    it("rings a hole as well as following the outside", () => {
        // Clear of the card's edge all round.
        const inner = frame.map((p) => ({ x: p.x === 0 ? 2 : p.x, y: p.y === 0 ? 2 : p.y }));
        const rings = echoes([inner, hole], 1);
        // The first echo is one round the outside and one round the hole.
        const near = (ring: Point[], target: Point[]) => ring.every((p) => Math.abs(toEdge(p, [target]) - 1) < 0.01);
        expect(rings.some((ring) => near(ring, inner))).toBe(true);
        expect(rings.some((ring) => near(ring, hole))).toBe(true);
    });

    it("ripples out from the area's own edges, not the card's, running into the card's edge", () => {
        const card = curvePath([...CARD_RING], true);
        const tower: Point[] = [{ x: 25, y: 30 }, { x: 38, y: 30 }, { x: 38, y: 60 }, { x: 25, y: 60 }];
        const paths = echoes([card, tower], 2);
        expect(paths.length).toBeGreaterThan(10);
        // Every echo is a whole number of spacings from the tower - none
        // follows the card's edge - and they reach it.
        let reachCard = false;
        for (const path of paths) {
            for (const p of path) {
                const steps = toEdge(p, [tower]) / 2;
                expect(Math.abs(steps - Math.round(steps))).toBeLessThan(0.01);
                if (toEdge(p, [card]) < 0.01) reachCard = true;
            }
        }
        expect(reachCard).toBe(true);
    });

    it("echoes the card's edge when that is the area's only edge", () => {
        const card = curvePath([...CARD_RING], true);
        const [first] = echoes([card], 1);
        expect(first.every((p) => Math.abs(toEdge(p, [card]) - 1) < 0.01)).toBe(true);
    });
});

describe("swirls", () => {
    it("keeps its lines apart, and lays them out by the variation", () => {
        const one = swirls([frame], 1, 10, 0, 1);
        const two = swirls([frame], 1, 10, 0, 2);
        expect(one).not.toEqual(two);
        expect(one.length).toBeGreaterThan(20);
        // No line comes within half a spacing of another, give or take a step.
        const cells = new Map<string, { line: number; p: Point }[]>();
        one.forEach((line, n) => line.forEach((p) => {
            const key = `${Math.floor(p.x)},${Math.floor(p.y)}`;
            cells.set(key, [...(cells.get(key) ?? []), { line: n, p }]);
        }));
        let closest = Infinity;
        one.forEach((line, n) => line.forEach((p, i) => {
            if (i % 5 !== 0) return;
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    for (const q of cells.get(`${Math.floor(p.x) + dx},${Math.floor(p.y) + dy}`) ?? []) {
                        if (q.line !== n) closest = Math.min(closest, Math.hypot(q.p.x - p.x, q.p.y - p.y));
                    }
                }
            }
        }));
        expect(closest).toBeGreaterThan(0.45 - 0.2);
    });

    it("fills a whole card quickly enough to redraw as it is edited", () => {
        const card: Point[] = [{ x: 0, y: 0 }, { x: 63, y: 0 }, { x: 63, y: 88 }, { x: 0, y: 88 }];
        const started = performance.now();
        expect(swirls([card], 1, 12, 0, 1).length).toBeGreaterThan(50);
        expect(performance.now() - started).toBeLessThan(2000);
    });
});

describe("circuit", () => {
    it("lays traces that never cross, each with pads, more of them the denser it is", () => {
        const sparse = circuit([frame], 1, 20, 0, 3);
        const dense = circuit([frame], 1, 90, 0, 3);
        const traces = (paths: Point[][]) => paths.filter((path) => !closedLoop(path));
        expect(traces(dense).length).toBeGreaterThan(traces(sparse).length);
        const lines = traces(dense);
        for (let i = 0; i < lines.length; i++) {
            for (let j = i + 1; j < lines.length; j++) expect(properCrossing(lines[i], lines[j])).toBe(false);
        }
        // Pads at the traces' ends - those the area's edge cuts through are no longer loops.
        expect(dense.filter(closedLoop).length).toBeGreaterThan(lines.length);
        expect(circuit([frame], 1, 90, 0, 3)).toEqual(dense);
    });
});

describe("sheets", () => {
    /** Total length of the paths. */
    const length = (paths: Point[][]) => paths.reduce((sum, path) => {
        for (let i = 0; i + 1 < path.length; i++) sum += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
        return sum;
    }, 0);

    it("does not change an area's pattern as the area is edited - only where it is cut", () => {
        const big: Point[] = [{ x: 5, y: 5 }, { x: 55, y: 5 }, { x: 55, y: 80 }, { x: 5, y: 80 }];
        // The same area with a corner pulled in.
        const edited: Point[] = [{ x: 5, y: 5 }, { x: 55, y: 5 }, { x: 40, y: 60 }, { x: 5, y: 80 }];
        for (const id of ["polygon", "gears", "swirls", "pcb", "music"]) {
            const fill = (rings: Point[][]) =>
                areaFillPaths({ id: "a", kind: "area", name: "A", rings, fill: defaultFill(id), outline: false });
            // Cutting the first fill to the edited area gives the edited area's fill.
            const cut = clipToRegion(fill([big]), regionOf([edited]));
            expect(Math.abs(length(cut) - length(fill([edited])))).toBeLessThan(0.01 * length(cut));
        }
    });
});
