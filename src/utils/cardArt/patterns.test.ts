import { describe, expect, it } from "vitest";
import {
    PATTERNS, areaFillPaths, areasAbove, defaultFill, fillInset, getPattern, hatch, paramsWithDefaults, withPattern,
} from "./patterns";
import { pointInRings } from "./geometry";
import type { AreaShape, Point } from "./types";

const rectangle: Point[] = [
    { x: 10, y: 10 },
    { x: 30, y: 10 },
    { x: 30, y: 20 },
    { x: 10, y: 20 },
];

const hole: Point[] = [
    { x: 15, y: 12 },
    { x: 25, y: 12 },
    { x: 25, y: 18 },
    { x: 15, y: 18 },
];

function midpoint(segment: Point[]): Point {
    return { x: (segment[0].x + segment[1].x) / 2, y: (segment[0].y + segment[1].y) / 2 };
}

function area(rings: Point[][], type: string, params: Record<string, number>): AreaShape {
    return { id: "a", kind: "area", name: "Area 1", rings, fill: { type, params }, outline: true };
}

describe("hatch", () => {
    it("fills a rectangle with horizontal lines on a fixed grid", () => {
        const lines = hatch([rectangle], 2, 0);
        // y = 10, 12, ... 18; the bottom edge at 20 is on the half-open boundary.
        expect(lines.map((l) => l[0].y)).toEqual([10, 12, 14, 16, 18]);
        for (const l of lines) {
            expect(Math.min(l[0].x, l[1].x)).toBeCloseTo(10);
            expect(Math.max(l[0].x, l[1].x)).toBeCloseTo(30);
        }
    });

    it("alternates direction so the pen does not travel back across the area", () => {
        const lines = hatch([rectangle], 2, 0);
        expect(lines[0][0].x).toBeLessThan(lines[0][1].x);
        expect(lines[1][0].x).toBeGreaterThan(lines[1][1].x);
    });

    it("keeps every line inside the area and out of its holes, at any angle", () => {
        for (const angle of [0, 30, 45, 90, -60]) {
            const lines = hatch([rectangle, hole], 0.5, angle);
            expect(lines.length).toBeGreaterThan(0);
            for (const l of lines) {
                expect(pointInRings(midpoint(l), [rectangle, hole])).toBe(true);
            }
        }
    });

    it("skips a hole whose edge lies exactly on a line", () => {
        // At 0.5 mm spacing, x = 15 is both a vertical hatch line and the hole's left edge.
        const onEdge = hatch([rectangle, hole], 0.5, 90).filter((l) => Math.abs(l[0].x - 15) < 1e-9);
        expect(onEdge).toHaveLength(2);
        for (const l of onEdge) {
            for (const p of l) expect(p.y <= 12 || p.y >= 18).toBe(true);
        }
    });

    it("runs at the angle asked for, measured anticlockwise as seen on the card", () => {
        const [l] = hatch([rectangle], 1, 45);
        const dx = l[1].x - l[0].x;
        const dy = l[1].y - l[0].y;
        // Card y runs down, so a line rising to the right has y falling as x grows.
        expect(Math.sign(dx)).toBe(-Math.sign(dy));
        expect(Math.abs(dx)).toBeCloseTo(Math.abs(dy));
    });

    it("draws nothing for a degenerate spacing or ring", () => {
        expect(hatch([rectangle], 0, 0)).toEqual([]);
        expect(hatch([rectangle.slice(0, 2)], 1, 0)).toEqual([]);
    });
});

describe("pattern registry", () => {
    it("generates nothing for an unknown pattern rather than failing", () => {
        expect(areaFillPaths(area([rectangle], "from-the-future", {}))).toEqual([]);
    });

    it("crosshatches as two hatches at right angles", () => {
        const one = areaFillPaths(area([rectangle], "hatch", { spacing: 1, angle: 0 })).length;
        const vertical = hatch([rectangle], 1, 90).length;
        expect(areaFillPaths(area([rectangle], "crosshatch", { spacing: 1, angle: 0 })).length).toBe(one + vertical);
    });

    it("gives every pattern a default for each of its settings", () => {
        for (const pattern of PATTERNS) {
            expect(Object.keys(defaultFill(pattern.id).params).sort()).toEqual(pattern.params.map((p) => p.key).sort());
        }
    });

    it("hatches new areas solid by default: level lines a fine pen's width apart", () => {
        expect(defaultFill().params).toEqual({ spacing: 0.45, angle: 0 });
        expect(defaultFill("crosshatch").params).toEqual({ spacing: 0.45, angle: 0 });
        // Grids turn to 45 too; swirls flow along the card, and they and
        // traces keep their own wider spacing, as they go no finer than 0.5.
        for (const grid of ["polygon", "gears", "pcb"]) expect(defaultFill(grid).params.rotation).toBe(45);
        expect(defaultFill("swirls").params).toMatchObject({ rotation: 0, spacing: 1 });
        expect(defaultFill("pcb").params.spacing).toBe(1);
        // Music runs along the card, in staves 6 mm high.
        expect(defaultFill("music").params).toEqual({ style: 0, staff: 6, gap: 150, wave: 40, density: 60, rotation: 0, seed: 1 });
    });

    it("keeps settings when switching pattern, so shared ones carry over", () => {
        const fill = withPattern({ type: "hatch", params: { spacing: 2.5, angle: 10 } }, "none");
        expect(fill.type).toBe("none");
        expect(withPattern(fill, "crosshatch").params).toMatchObject({ spacing: 2.5, angle: 10 });
    });

    it("falls back to defaults for missing settings", () => {
        expect(areaFillPaths(area([rectangle], "hatch", {})).length).toBeGreaterThan(0);
    });

    it("brings settings carried over from another pattern into range", () => {
        const swirls = getPattern("swirls")!;
        // Hatching goes finer than swirls do.
        expect(paramsWithDefaults(swirls, { spacing: 0.2 }).spacing).toBe(0.5);
        expect(paramsWithDefaults(swirls, { spacing: 99 }).spacing).toBe(10);
        // A choice not on offer is its default.
        expect(paramsWithDefaults(getPattern("polygon")!, { sides: 5 }).sides).toBe(6);
    });
});

describe("fill inset", () => {
    const hatched = (inset?: number): AreaShape => ({ ...area([rectangle], "hatch", { spacing: 0.5, angle: 0 }), inset });

    it("stops the fill that far inside the area's edge, all round", () => {
        const paths = areaFillPaths(hatched(1));
        expect(paths.length).toBeGreaterThan(0);
        const points = paths.flat();
        expect(Math.min(...points.map((p) => p.x))).toBeCloseTo(11, 2);
        expect(Math.max(...points.map((p) => p.x))).toBeCloseTo(29, 2);
        expect(Math.min(...points.map((p) => p.y))).toBeGreaterThanOrEqual(11 - 1e-6);
        expect(Math.max(...points.map((p) => p.y))).toBeLessThanOrEqual(19 + 1e-6);
        // Without one, it runs to the edge.
        const full = areaFillPaths(hatched()).flat();
        expect(Math.min(...full.map((p) => p.x))).toBeCloseTo(10, 2);
    });

    it("insets round holes and the areas on top as well", () => {
        const holed: AreaShape = { ...area([rectangle, hole], "hatch", { spacing: 0.5, angle: 0 }), inset: 0.5 };
        for (const path of areaFillPaths(holed)) {
            const mid = midpoint(path);
            // Nowhere within half a millimetre of the hole.
            const inHole = mid.x > 14.5 && mid.x < 25.5 && mid.y > 11.5 && mid.y < 18.5;
            expect(inHole).toBe(false);
        }
    });

    it("fills nothing when the inset leaves nothing", () => {
        // Rows 0.5 apart from y = 12 to 17.5 in what is left.
        expect(areaFillPaths(hatched(2))).toHaveLength(12);
        expect(areaFillPaths({ ...hatched(), rings: [[{ x: 10, y: 10 }, { x: 13, y: 10 }, { x: 13, y: 13 }, { x: 10, y: 13 }]], inset: 2 })).toEqual([]);
    });

    it("is none unless set, and kept in range", () => {
        expect(fillInset(hatched())).toBe(0);
        expect(fillInset(hatched(0.25))).toBe(0.25);
        expect(fillInset(hatched(-1))).toBe(0);
        expect(fillInset(hatched(99))).toBe(2);
    });
});

describe("areas on top", () => {
    const top = (id: string, ring: Point[], hidden = false): AreaShape =>
        ({ id, kind: "area", name: id, rings: [ring], fill: { type: "none", params: {} }, outline: true, hidden });

    it("fill only the part of an area not under them", () => {
        const under = area([rectangle], "hatch", { spacing: 0.5, angle: 0 });
        const over = top("b", hole);
        const lines = areaFillPaths(under, [over]);
        expect(lines.length).toBeGreaterThan(0);
        for (const l of lines) {
            const mid = midpoint(l);
            expect(pointInRings(mid, [rectangle]) && !pointInRings(mid, [hole])).toBe(true);
        }
        // Not under anything, it is filled right across.
        expect(areaFillPaths(under).some((l) => pointInRings(midpoint(l), [hole]))).toBe(true);
    });

    it("are the visible areas after each one, as they are drawn", () => {
        const a = area([rectangle], "hatch", {});
        const b = top("b", hole);
        const hidden = top("c", hole, true);
        const above = areasAbove([a, { id: "l", kind: "line", name: "l", points: [], closed: false }, b, hidden]);
        expect(above.get("a")).toEqual([b]);
        expect(above.get("b")).toEqual([]);
        expect(above.has("c")).toBe(false);
    });

    it("keep the pen on the card", () => {
        const wide = area([[{ x: -20, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 20 }, { x: -20, y: 20 }]], "hatch", { spacing: 1, angle: 0 });
        for (const l of areaFillPaths(wide)) {
            for (const p of l) {
                expect(p.x).toBeGreaterThanOrEqual(-1e-6);
                expect(p.x).toBeLessThanOrEqual(63 + 1e-6);
            }
        }
    });
});
