import { describe, expect, it } from "vitest";
import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../pdf/dxfGenerator";
import { CARD_RING, clipToConvex } from "./card";
import { curvePath } from "./geometry";

const { width, height } = CARD_DIMENSIONS;

describe("CARD_RING", () => {
    it("runs round the card's edges and rounds its corners", () => {
        const path = curvePath([...CARD_RING], true);
        expect(Math.min(...path.map((p) => p.x))).toBeCloseTo(0, 9);
        expect(Math.max(...path.map((p) => p.x))).toBeCloseTo(width, 9);
        expect(Math.max(...path.map((p) => p.y))).toBeCloseTo(height, 9);
        // Round each corner as a quarter circle, to within a hundredth of a millimetre.
        const r = MTG_CORNER_RADIUS;
        const corner = path.filter((p) => p.x < r && p.y < r);
        expect(corner.length).toBeGreaterThan(3);
        for (const p of corner) expect(Math.abs(Math.hypot(p.x - r, p.y - r) - r)).toBeLessThan(0.01);
    });
});

describe("clipToConvex", () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

    it("keeps what is inside, cuts what crosses the edge, and drops what is outside", () => {
        const clipped = clipToConvex([
            [{ x: 2, y: 2 }, { x: 8, y: 2 }],
            [{ x: -5, y: 5 }, { x: 15, y: 5 }],
            [{ x: 20, y: 0 }, { x: 30, y: 0 }],
        ], square);
        expect(clipped).toEqual([
            [{ x: 2, y: 2 }, { x: 8, y: 2 }],
            [{ x: 0, y: 5 }, { x: 10, y: 5 }],
        ]);
    });

    it("splits a path that leaves and comes back", () => {
        const clipped = clipToConvex([[{ x: 2, y: 2 }, { x: 2, y: 15 }, { x: 8, y: 15 }, { x: 8, y: 2 }]], square);
        expect(clipped).toEqual([
            [{ x: 2, y: 2 }, { x: 2, y: 10 }],
            [{ x: 8, y: 10 }, { x: 8, y: 2 }],
        ]);
    });

    it("works whichever way round the polygon goes", () => {
        const clipped = clipToConvex([[{ x: -5, y: 5 }, { x: 15, y: 5 }]], [...square].reverse());
        expect(clipped).toEqual([[{ x: 0, y: 5 }, { x: 10, y: 5 }]]);
    });

    it("keeps pen lines on the card by default", () => {
        const [line] = clipToConvex([[{ x: -10, y: 40 }, { x: width + 10, y: 40 }]]);
        expect(line).toEqual([{ x: 0, y: 40 }, { x: width, y: 40 }]);
    });
});
