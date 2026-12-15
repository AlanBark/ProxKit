import { describe, expect, it } from "vitest";
import {
    closestOnSegment, curveCount, curvePath, insertVertex, moveVertex, nearestSegment, pathSpans, pointInRings, removeVertex,
    setAllSmooth, setVertexSmooth, shapePaths, shapesInside, translateShape,
} from "./geometry";
import type { AreaShape, LineShape, Point, Vertex } from "./types";

const square: Vertex[] = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
];

const curved = (points: Point[]): Vertex[] => points.map((p) => ({ ...p, smooth: true }));

function area(rings: Vertex[][]): AreaShape {
    return { id: "a", kind: "area", name: "Area 1", rings, fill: { type: "none", params: {} }, outline: true };
}

function line(points: Vertex[], closed = false): LineShape {
    return { id: "l", kind: "line", name: "Line 1", points, closed };
}

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;

function heading(from: Point, to: Point): number {
    return Math.atan2(to.y - from.y, to.x - from.x);
}

function turn(a: number, b: number): number {
    const d = Math.abs(a - b) % (2 * Math.PI);
    return Math.min(d, 2 * Math.PI - d);
}

/** Centripetal Catmull-Rom as defined (Barry-Goldman), to check the Bezier form against. */
function catmullRom(p0: Point, p1: Point, p2: Point, p3: Point, u: number): Point {
    const knot = (a: Point, b: Point) => Math.sqrt(Math.hypot(a.x - b.x, a.y - b.y));
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const t = t1 + (t2 - t1) * u;
    const lerp = (a: Point, b: Point, ta: number, tb: number): Point => {
        const w = (t - ta) / (tb - ta);
        return { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w };
    };
    const a1 = lerp(p0, p1, 0, t1);
    const a2 = lerp(p1, p2, t1, t2);
    const a3 = lerp(p2, p3, t2, t3);
    return lerp(lerp(a1, a2, 0, t2), lerp(a2, a3, t1, t3), t1, t2);
}

describe("curvePath", () => {
    it("leaves a path of corners exactly as it was", () => {
        expect(curvePath(square, true)).toEqual(square);
        expect(curvePath(square, false)).toEqual(square);
    });

    it("passes through every point it was given", () => {
        const points = curved([{ x: 0, y: 0 }, { x: 5, y: 8 }, { x: 12, y: 3 }, { x: 20, y: 9 }]);
        const path = curvePath(points, false);
        for (const p of points) expect(path.some((c) => near(c, p))).toBe(true);
        expect(path[0]).toEqual({ x: 0, y: 0 });
        expect(path[path.length - 1]).toEqual({ x: 20, y: 9 });
    });

    it("draws centripetal Catmull-Rom curves through curve points", () => {
        const ring = curved([{ x: 0, y: 0 }, { x: 14, y: 2 }, { x: 11, y: 9 }, { x: 3, y: 12 }, { x: 1, y: 5 }]);
        const spans = pathSpans(ring, true);
        const at = (i: number) => ring[(i + ring.length) % ring.length];
        spans.forEach((span, i) => {
            span.forEach((p, k) => {
                const expected = catmullRom(at(i - 1), at(i), at(i + 1), at(i + 2), k / (span.length - 1));
                expect(p.x).toBeCloseTo(expected.x, 9);
                expect(p.y).toBeCloseTo(expected.y, 9);
            });
        });
    });

    it("adds points between curve points, finely enough for a pen", () => {
        const path = curvePath(curved(square), true);
        expect(path.length).toBeGreaterThan(square.length * 10);
        for (let i = 1; i < path.length; i++) {
            expect(Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y)).toBeLessThan(0.5);
        }
    });

    it("does not repeat the start of a closed curve at its end", () => {
        const path = curvePath(curved(square), true);
        expect(path[path.length - 1]).not.toEqual(path[0]);
    });

    it("joins two corners with a straight segment, even in a curving path", () => {
        // The top edge has corners at both ends; the rest curves.
        const ring: Vertex[] = [square[0], square[1], { ...square[2], smooth: true }, { ...square[3], smooth: true }];
        const [top, right] = pathSpans(ring, true);
        expect(top).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
        expect(right.length).toBeGreaterThan(2);
    });

    it("bends smoothly through a curve point and turns sharply at a corner", () => {
        const points: Vertex[] = [
            { x: 0, y: 0 },
            { x: 10, y: 6, smooth: true },
            { x: 20, y: 0 },
            { x: 30, y: 6 },
        ];
        const path = curvePath(points, false);
        const angleAt = (vertex: Point) => {
            const i = path.findIndex((p) => near(p, vertex));
            return turn(heading(path[i - 1], path[i]), heading(path[i], path[i + 1]));
        };
        expect(angleAt(points[1])).toBeLessThan(0.1);
        expect(angleAt(points[2])).toBeGreaterThan(0.5);
    });

    it("treats the ends of an open path as corners", () => {
        expect(curvePath(curved([{ x: 0, y: 0 }, { x: 5, y: 5 }]), false)).toEqual([{ x: 0, y: 0 }, { x: 5, y: 5 }]);
    });

    it("copes with repeated points", () => {
        const path = curvePath(curved([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 1 }]), false);
        expect(path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    });

    it("gives the pen plain points, without the kind of point they came from", () => {
        expect(curvePath(curved(square), true).every((p) => !("smooth" in p))).toBe(true);
    });
});

describe("shapePaths", () => {
    it("is the points themselves until some of them curve", () => {
        expect(shapePaths(area([square]))).toEqual([square]);
        expect(shapePaths(area([curved(square)]))[0].length).toBeGreaterThan(square.length);
    });
});

describe("corners and curves", () => {
    it("switches one point, and all of them", () => {
        const one = setVertexSmooth(area([square]), { ring: 0, index: 2 }, true);
        expect(one.kind === "area" && one.rings[0].map((v) => !!v.smooth)).toEqual([false, false, true, false]);
        expect(curveCount(one)).toEqual({ curves: 1, points: 4 });

        const all = setAllSmooth(one, true);
        expect(curveCount(all)).toEqual({ curves: 4, points: 4 });
        // Corners carry no flag at all, so files stay as they were.
        expect(setAllSmooth(all, false)).toEqual(area([square]));
    });

    it("keeps each point's kind when the shape is edited", () => {
        const shape = area([curved(square)]);
        const moved = moveVertex(shape, { ring: 0, index: 1 }, { x: 12, y: 1 });
        expect(moved.kind === "area" && moved.rings[0][1]).toEqual({ x: 12, y: 1, smooth: true });
        const shifted = translateShape(shape, 1, 1);
        expect(shifted.kind === "area" && shifted.rings[0].every((v) => v.smooth)).toBe(true);
    });

    it("measures to the curve as drawn, and says whether it curves there", () => {
        const arc = line([{ x: 0, y: 0 }, { x: 10, y: 10, smooth: true }, { x: 20, y: 0 }]);
        const [first] = pathSpans(arc.points, false);
        const onCurve = first[Math.floor(first.length / 2)];
        // Well away from the straight line between the span's points...
        expect(closestOnSegment(onCurve, arc.points[0], arc.points[1]).distance).toBeGreaterThan(0.3);
        // ...but on the path, which is what a double-click there is aimed at.
        const hit = nearestSegment(arc, onCurve)!;
        expect(hit).toMatchObject({ ring: 0, index: 1, curved: true });
        expect(hit.distance).toBeLessThan(1e-9);
        expect(nearestSegment(area([square]), { x: 5, y: -1 })!.curved).toBe(false);
    });
});

describe("editing", () => {
    it("moves one vertex of one ring", () => {
        const moved = moveVertex(area([square, square]), { ring: 1, index: 2 }, { x: 7, y: 7 });
        expect(moved.kind === "area" && moved.rings[1][2]).toEqual({ x: 7, y: 7 });
        expect(moved.kind === "area" && moved.rings[0]).toEqual(square);
    });

    it("inserts a point where nearestSegment says", () => {
        const shape = area([square]);
        const hit = nearestSegment(shape, { x: 5, y: -1 })!;
        expect(hit).toMatchObject({ ring: 0, index: 1, point: { x: 5, y: 0 }, distance: 1 });
        const inserted = insertVertex(shape, hit, hit.point);
        expect(inserted.kind === "area" && inserted.rings[0][1]).toEqual({ x: 5, y: 0 });
    });

    it("finds the closing segment of a ring, but not of an open line", () => {
        const hit = nearestSegment(area([square]), { x: -1, y: 5 })!;
        expect(hit.index).toBe(4);
        const open = nearestSegment(line(square), { x: -1, y: 5 })!;
        expect(open.distance).toBeGreaterThan(1);
    });

    it("removes the shape when its boundary gets too small, but only the hole when a hole does", () => {
        const triangle = square.slice(0, 3);
        expect(removeVertex(area([triangle]), { ring: 0, index: 0 })).toBeNull();
        const withHole = removeVertex(area([square, triangle]), { ring: 1, index: 0 });
        expect(withHole?.kind === "area" && withHole.rings).toEqual([square]);
    });

    it("opens a loop that is down to two points rather than deleting it", () => {
        const result = removeVertex(line(square.slice(0, 3), true), { ring: 0, index: 0 });
        expect(result).toMatchObject({ kind: "line", closed: false, points: square.slice(1, 3) });
    });

    it("translates every point, rounded to the micron", () => {
        const moved = translateShape(line([{ x: 1, y: 1 }, { x: 2, y: 2 }]), 0.1 + 0.2, 1 / 3);
        expect(moved.kind === "line" && moved.points).toEqual([{ x: 1.3, y: 1.333 }, { x: 2.3, y: 2.333 }]);
    });
});

describe("pointInRings", () => {
    it("treats an inner ring as a hole", () => {
        const hole = [{ x: 3, y: 3 }, { x: 7, y: 3 }, { x: 7, y: 7 }, { x: 3, y: 7 }];
        expect(pointInRings({ x: 1, y: 1 }, [square, hole])).toBe(true);
        expect(pointInRings({ x: 5, y: 5 }, [square, hole])).toBe(false);
        expect(pointInRings({ x: 15, y: 5 }, [square, hole])).toBe(false);
    });
});

describe("shapesInside", () => {
    const stroke = (id: string, points: Vertex[]): LineShape => ({ id, kind: "line", name: id, points, closed: false });

    it("takes in the shapes wholly inside the box, whichever way it was dragged", () => {
        const shapes = [
            stroke("in", [{ x: 2, y: 2 }, { x: 8, y: 8 }]),
            stroke("clipped", [{ x: 5, y: 5 }, { x: 15, y: 5 }]),
            stroke("out", [{ x: 20, y: 20 }, { x: 30, y: 30 }]),
        ];
        expect(shapesInside(shapes, { x: 0, y: 0 }, { x: 10, y: 10 })).toEqual(["in"]);
        expect(shapesInside(shapes, { x: 40, y: 40 }, { x: 0, y: 0 })).toEqual(["in", "clipped", "out"]);
    });

    it("counts a curve by the way it bulges, not just its points", () => {
        // Through (0, 0), (5, 4) and (10, 0): the curve rises a little past 4 near its middle.
        const arch = stroke("arch", [{ x: 0, y: 0 }, { x: 5, y: 4, smooth: true }, { x: 10, y: 0 }]);
        expect(shapesInside([arch], { x: -1, y: -1 }, { x: 11, y: 4.5 })).toEqual(["arch"]);
        const bulge = Math.max(...shapePaths(arch)[0].map((p) => p.y));
        expect(shapesInside([arch], { x: -1, y: -1 }, { x: 11, y: bulge - 0.01 })).toEqual([]);
    });
});
