import { describe, expect, it } from "vitest";
import {
    canLoop, closestOnSegment, cubicAt, curveCount, curveData, curvePath, handlesFromCurvePoints, insertVertex,
    moveHandle, moveVertex, nearestSegment, pathSpans, pointInRings, pullHandles, removeVertex, segmentAt, segments,
    setAllSmooth, setVertexSmooth, shapePaths, shapesInside, splitSegment, translateShape,
} from "./geometry";
import type { AreaShape, LineShape, Point, Vertex } from "./types";

const square: Vertex[] = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
];

/** Curve points as the first files had them, with the handles that draw the same Catmull-Rom curve. */
const curved = (points: Point[], closed: boolean): Vertex[] =>
    handlesFromCurvePoints(points.map((p) => ({ ...p, smooth: true })), closed);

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
        const points = curved([{ x: 0, y: 0 }, { x: 5, y: 8 }, { x: 12, y: 3 }, { x: 20, y: 9 }], false);
        const path = curvePath(points, false);
        for (const p of points) expect(path.some((c) => near(c, p))).toBe(true);
        expect(path[0]).toEqual({ x: 0, y: 0 });
        expect(path[path.length - 1]).toEqual({ x: 20, y: 9 });
    });

    it("follows each segment's curve within a hundredth of a millimetre", () => {
        const ring = curved(square, true);
        segments(ring, true).forEach((segment, i) => {
            const span = pathSpans(ring, true)[i];
            const steps = span.length - 1;
            expect(steps).toBeGreaterThan(5);
            for (let k = 0; k < steps; k++) {
                const middle = { x: (span[k].x + span[k + 1].x) / 2, y: (span[k].y + span[k + 1].y) / 2 };
                const onCurve = cubicAt(segment, (k + 0.5) / steps);
                expect(Math.hypot(middle.x - onCurve.x, middle.y - onCurve.y)).toBeLessThan(0.0101);
            }
        });
    });

    it("does not repeat the start of a closed curve at its end", () => {
        const path = curvePath(curved(square, true), true);
        expect(path[path.length - 1]).not.toEqual(path[0]);
    });

    it("joins two anchors with no handles facing each other by a straight line", () => {
        const ring: Vertex[] = [
            square[0],
            square[1],
            { ...square[2], handleOut: { x: 0, y: 3 } },
            square[3],
        ];
        const [top, right, bottom, left] = pathSpans(ring, true);
        expect(top).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
        expect(right).toEqual([{ x: 10, y: 0 }, { x: 10, y: 10 }]);
        expect(bottom.length).toBeGreaterThan(2);
        expect(left).toEqual([{ x: 0, y: 10 }, { x: 0, y: 0 }]);
    });

    it("bends smoothly through a smooth point and turns sharply at a corner", () => {
        const points = handlesFromCurvePoints([
            { x: 0, y: 0 },
            { x: 10, y: 6, smooth: true },
            { x: 20, y: 0 },
            { x: 30, y: 6 },
        ], false);
        // Which way the path arrives at point i, and leaves it.
        const angleAt = (i: number) => {
            const arriving = segmentAt(points, i - 1);
            const leaving = segmentAt(points, i);
            return turn(
                heading(cubicAt(arriving, 0.999), cubicAt(arriving, 1)),
                heading(cubicAt(leaving, 0), cubicAt(leaving, 0.001))
            );
        };
        expect(angleAt(1)).toBeLessThan(0.01);
        expect(angleAt(2)).toBeGreaterThan(0.5);
    });

    it("copes with repeated points", () => {
        const path = curvePath(curved([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 1 }], false), false);
        expect(path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    });

    it("gives the pen plain points, without handles", () => {
        expect(curvePath(curved(square, true), true).every((p) => Object.keys(p).join() === "x,y")).toBe(true);
    });
});

describe("handlesFromCurvePoints", () => {
    it("gives the handles that draw the centripetal Catmull-Rom curve the first files drew", () => {
        const ring = curved([{ x: 0, y: 0 }, { x: 14, y: 2 }, { x: 11, y: 9 }, { x: 3, y: 12 }, { x: 1, y: 5 }], true);
        const at = (i: number) => ring[(i + ring.length) % ring.length];
        segments(ring, true).forEach((segment, i) => {
            for (const u of [0.1, 0.25, 0.5, 0.8]) {
                const expected = catmullRom(at(i - 1), at(i), at(i + 1), at(i + 2), u);
                const actual = cubicAt(segment, u);
                // Handles are kept to the micron.
                expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(2e-3);
            }
        });
    });

    it("treats the ends of an open path as corners, and leaves corners beside corners straight", () => {
        expect(curved([{ x: 0, y: 0 }, { x: 5, y: 5 }], false)).toEqual([{ x: 0, y: 0, smooth: true }, { x: 5, y: 5, smooth: true }]);
        const [first] = handlesFromCurvePoints([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 9, y: 3, smooth: true }], false);
        expect(first).toEqual({ x: 0, y: 0 });
    });
});

describe("shapePaths", () => {
    it("is the points themselves until some of them curve", () => {
        expect(shapePaths(area([square]))).toEqual([square]);
        expect(shapePaths(area([curved(square, true)]))[0].length).toBeGreaterThan(square.length);
    });
});

describe("curveData", () => {
    it("draws straight lines as lines and curves as the cubics they are", () => {
        expect(curveData(square, true)).toBe("M0 0L10 0L10 10L0 10L0 0Z");
        const bent: Vertex[] = [{ x: 0, y: 0, handleOut: { x: 2, y: -3 } }, { x: 10, y: 0, handleIn: { x: -1, y: -2 } }];
        expect(curveData(bent, false)).toBe("M0 0C2 -3 9 -2 10 0");
    });
});

describe("corners and curves", () => {
    it("switches one point, and all of them", () => {
        const one = setVertexSmooth(area([square]), { ring: 0, index: 2 }, true);
        expect(one.kind === "area" && one.rings[0].map((v) => !!v.smooth)).toEqual([false, false, true, false]);
        expect(curveCount(one)).toEqual({ curves: 1, points: 4 });

        const all = setAllSmooth(one, true);
        expect(curveCount(all)).toEqual({ curves: 4, points: 4 });
        // Corners lose their handles and carry no flag, so files stay as they were.
        expect(setAllSmooth(all, false)).toEqual(area([square]));
        // Even a corner that had handles of its own.
        const pulled = area([[square[0], { ...square[1], handleOut: { x: 2, y: 2 } }, square[2], square[3]]]);
        expect(setAllSmooth(pulled, false)).toEqual(area([square]));
    });

    it("gives a point made smooth handles in line, along its neighbours", () => {
        const one = setVertexSmooth(line(square), { ring: 0, index: 1 }, true);
        const v = one.kind === "line" ? one.points[1] : null;
        expect(v?.handleIn && v.handleOut).toBeTruthy();
        const cross = v!.handleIn!.x * v!.handleOut!.y - v!.handleIn!.y * v!.handleOut!.x;
        expect(Math.abs(cross)).toBeLessThan(1e-3);
        // Pointing back towards the point before and on towards the one after.
        expect(v!.handleIn!.x).toBeLessThan(0);
        expect(v!.handleOut!.y).toBeGreaterThan(0);
    });

    it("lines up a corner's own handles when it is made smooth", () => {
        const kinked = line([{ x: 0, y: 0 }, { x: 5, y: 0, handleIn: { x: -2, y: 0 }, handleOut: { x: 0, y: 3 } }, { x: 9, y: 9 }]);
        const result = setVertexSmooth(kinked, { ring: 0, index: 1 }, true);
        const v = result.kind === "line" ? result.points[1] : null;
        expect(Math.hypot(v!.handleIn!.x, v!.handleIn!.y)).toBeCloseTo(2, 2);
        expect(Math.hypot(v!.handleOut!.x, v!.handleOut!.y)).toBeCloseTo(3, 2);
        const cross = v!.handleIn!.x * v!.handleOut!.y - v!.handleIn!.y * v!.handleOut!.x;
        expect(Math.abs(cross)).toBeLessThan(1e-2);
    });

    it("keeps each point's kind and handles when the shape is edited", () => {
        const shape = area([curved(square, true)]);
        const handles = { handleIn: shape.rings[0][1].handleIn, handleOut: shape.rings[0][1].handleOut };
        const moved = moveVertex(shape, { ring: 0, index: 1 }, { x: 12, y: 1 });
        expect(moved.kind === "area" && moved.rings[0][1]).toEqual({ x: 12, y: 1, smooth: true, ...handles });
        const shifted = translateShape(shape, 1, 1);
        expect(shifted.kind === "area" && shifted.rings[0].every((v) => v.smooth)).toBe(true);
    });

    it("measures to the curve as drawn, and says whether it curves there", () => {
        const arc = line(handlesFromCurvePoints([{ x: 0, y: 0 }, { x: 10, y: 10, smooth: true }, { x: 20, y: 0 }], false));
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

    it("keeps a loop of two points closed while a curve goes round between them", () => {
        const o = curved([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], true);
        const result = removeVertex(line(o, true), { ring: 0, index: 2 });
        expect(result).toMatchObject({ kind: "line", closed: true });
        expect(canLoop([{ x: 0, y: 0 }, { x: 4, y: 0 }])).toBe(false);
    });

    it("adds a point on a curve without changing its shape", () => {
        const bent = line([{ x: 0, y: 0, handleOut: { x: 3, y: -6 } }, { x: 10, y: 0, handleIn: { x: -2, y: -5 } }]);
        const before = segmentAt(bent.points, 0);
        const split = splitSegment(bent, { ring: 0, index: 1, t: 0.3 });
        const points = split.kind === "line" ? split.points : [];
        expect(points).toHaveLength(3);
        expect(points[1].smooth).toBe(true);
        const [first, second] = [segmentAt(points, 0), segmentAt(points, 1)];
        for (const s of [0, 0.2, 0.5, 0.9, 1]) {
            const a = cubicAt(first, s);
            const b = cubicAt(before, 0.3 * s);
            expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(2e-3);
            const c = cubicAt(second, s);
            const d = cubicAt(before, 0.3 + 0.7 * s);
            expect(Math.hypot(c.x - d.x, c.y - d.y)).toBeLessThan(2e-3);
        }
    });

    it("adds a corner on a straight line", () => {
        const split = splitSegment(line(square), { ring: 0, index: 1, t: 0.25 });
        expect(split.kind === "line" && split.points[1]).toEqual({ x: 2.5, y: 0 });
    });

    it("swings a smooth point's other handle round in line, or breaks them apart", () => {
        const smooth = line([{ x: 0, y: 0 }, { x: 5, y: 5, handleIn: { x: -2, y: 0 }, handleOut: { x: 4, y: 0 }, smooth: true }]);
        const turned = moveHandle(smooth, { ring: 0, index: 1 }, "out", { x: 5, y: 8 });
        expect(turned.kind === "line" && turned.points[1]).toEqual({
            x: 5, y: 5, handleIn: { x: 0, y: -2 }, handleOut: { x: 0, y: 3 }, smooth: true,
        });
        const broken = moveHandle(smooth, { ring: 0, index: 1 }, "out", { x: 5, y: 8 }, true);
        expect(broken.kind === "line" && broken.points[1]).toEqual({
            x: 5, y: 5, handleIn: { x: -2, y: 0 }, handleOut: { x: 0, y: 3 },
        });
    });

    it("pulls handles out of a point either side of it, or just ahead", () => {
        expect(pullHandles({ x: 1, y: 1 }, { x: 4, y: 5 })).toEqual({
            x: 1, y: 1, handleIn: { x: -3, y: -4 }, handleOut: { x: 3, y: 4 }, smooth: true,
        });
        expect(pullHandles({ x: 1, y: 1 }, { x: 4, y: 5 }, true)).toEqual({ x: 1, y: 1, handleOut: { x: 3, y: 4 } });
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
        const arch = stroke("arch", handlesFromCurvePoints([{ x: 0, y: 0 }, { x: 5, y: 4, smooth: true }, { x: 10, y: 0 }], false));
        expect(shapesInside([arch], { x: -1, y: -1 }, { x: 11, y: 4.5 })).toEqual(["arch"]);
        const bulge = Math.max(...shapePaths(arch)[0].map((p) => p.y));
        expect(shapesInside([arch], { x: -1, y: -1 }, { x: 11, y: bulge - 0.01 })).toEqual([]);
    });
});
