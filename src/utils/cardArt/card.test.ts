import { describe, expect, it } from "vitest";
import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../pdf/dxfGenerator";
import { CARD_RING } from "./card";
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
