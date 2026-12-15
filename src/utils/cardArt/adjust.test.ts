import { describe, expect, it } from "vitest";
import {
    ADJUSTMENTS, LIGHTNESS_STEP, adjustValue, adjustmentMatrix, blendAdjusted, changesImage, matrixValues,
    pixelBounds, stepLightness, withAdjustment, withImageAdjust,
} from "./adjust";
import { adjustingAreas } from "./renderImage";
import type { AreaShape, ImageAdjust, LineShape } from "./types";

const ONE_PIXEL = { left: 0, top: 0, width: 1, height: 1 };
const COVERED = new Uint8ClampedArray([0, 0, 0, 255]);

/** One colour through the adjustments, as the exported image gets them. */
function apply(adjust: ImageAdjust | undefined, rgb: [number, number, number]): number[] {
    const source = new Uint8ClampedArray([...rgb, 255]);
    const target = new Uint8ClampedArray(source);
    blendAdjusted(target, source, 1, COVERED, ONE_PIXEL, adjustmentMatrix(adjust));
    return Array.from(target.slice(0, 3));
}

const area: AreaShape = {
    id: "a",
    kind: "area",
    name: "Area 1",
    rings: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]],
    fill: { type: "none", params: {} },
    outline: true,
};

describe("image adjustments", () => {
    it("change nothing at zero", () => {
        expect(changesImage(undefined)).toBe(false);
        expect(changesImage({ lightness: 0 })).toBe(false);
        expect(apply(undefined, [10, 128, 250])).toEqual([10, 128, 250]);
        expect(matrixValues(adjustmentMatrix({}))).toBe("1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0");
        for (const adjustment of ADJUSTMENTS) {
            expect(matrixValues(adjustment.matrix(0))).toBe(matrixValues(adjustmentMatrix(undefined)));
        }
    });

    it("lighten towards white and darken towards black", () => {
        expect(apply({ lightness: 100 }, [0, 100, 200])).toEqual([255, 255, 255]);
        expect(apply({ lightness: -100 }, [0, 100, 200])).toEqual([0, 0, 0]);
        // Halfway, black lightens to mid grey and white darkens to it.
        expect(apply({ lightness: 50 }, [0, 0, 0])).toEqual([128, 128, 128]);
        expect(apply({ lightness: -50 }, [255, 255, 255])).toEqual([128, 128, 128]);
    });

    it("keep the ends of lightness absolute, whatever else is set", () => {
        expect(apply({ lightness: 100, contrast: 80, saturation: -50 }, [30, 60, 90])).toEqual([255, 255, 255]);
        expect(apply({ lightness: -100, contrast: -80, saturation: 50 }, [30, 60, 90])).toEqual([0, 0, 0]);
    });

    it("take colour down to grey with no saturation", () => {
        const [r, g, b] = apply({ saturation: -100 }, [200, 50, 10]);
        expect(r).toBe(g);
        expect(g).toBe(b);
        // SVG's luma weights, so the preview and the export agree.
        expect(Math.abs(r - (0.213 * 200 + 0.715 * 50 + 0.072 * 10))).toBeLessThanOrEqual(1);
    });

    it("spread tones away from mid grey with contrast, or flatten them into it", () => {
        expect(apply({ contrast: 100 }, [64, 64, 64])[0]).toBeLessThan(5);
        expect(apply({ contrast: 100 }, [192, 192, 192])[0]).toBeGreaterThan(250);
        expect(apply({ contrast: -100 }, [0, 255, 30])).toEqual([128, 128, 128]);
    });

    it("apply only under the mask, blending its soft edge", () => {
        // Three black pixels in a row; the mask covers the second fully and the third by half.
        const source = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
        const target = new Uint8ClampedArray(source);
        const mask = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 128]);
        blendAdjusted(target, source, 3, mask, { left: 1, top: 0, width: 2, height: 1 }, adjustmentMatrix({ lightness: 100 }));
        expect(Array.from(target)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255]);
    });

    it("start from the original pixels, so overlapping areas do not compound", () => {
        const source = new Uint8ClampedArray([0, 0, 0, 255]);
        const target = new Uint8ClampedArray(source);
        const half = adjustmentMatrix({ lightness: 50 });
        blendAdjusted(target, source, 1, COVERED, ONE_PIXEL, half);
        blendAdjusted(target, source, 1, COVERED, ONE_PIXEL, half);
        expect(Array.from(target.slice(0, 3))).toEqual([128, 128, 128]);
    });
});

describe("adjustment settings", () => {
    it("step lightness, stopping at the ends", () => {
        expect(stepLightness(undefined, "lighter")).toEqual({ lightness: LIGHTNESS_STEP });
        expect(stepLightness({ lightness: LIGHTNESS_STEP }, "darker")).toBeUndefined();
        const lightest = { lightness: 100 };
        expect(stepLightness(lightest, "lighter")).toBe(lightest);
        const darkest = { lightness: -100 };
        expect(stepLightness(darkest, "darker")).toBe(darkest);
    });

    it("drop settings back at zero, and keep ones this build does not know", () => {
        expect(withAdjustment({ lightness: 20 }, "lightness", 0)).toBeUndefined();
        expect(withAdjustment({ lightness: 20, posterize: 3 }, "lightness", 0)).toEqual({ posterize: 3 });
        expect(withAdjustment(undefined, "contrast", 250)).toEqual({ contrast: 100 });
        expect(withAdjustment(undefined, "contrast", 12.6)).toEqual({ contrast: 13 });
    });

    it("read missing or unreadable settings as zero", () => {
        expect(adjustValue({ lightness: Number.NaN }, "lightness")).toBe(0);
        expect(adjustValue(undefined, "contrast")).toBe(0);
    });

    it("leave no trace on an area that changes nothing", () => {
        const adjusted = withImageAdjust(area, { lightness: 10 });
        expect(adjusted.adjust).toEqual({ lightness: 10 });
        expect("adjust" in withImageAdjust(adjusted, undefined)).toBe(false);
    });

    it("come from visible areas only", () => {
        const lightened = { ...area, adjust: { lightness: 30 } };
        const line: LineShape = { id: "l", kind: "line", name: "Line 1", points: [], closed: false };
        expect(adjustingAreas([area, lightened, { ...lightened, id: "b", hidden: true }, line])).toEqual([lightened]);
    });
});

describe("pixelBounds", () => {
    it("covers the pixels an area touches, within the image", () => {
        expect(pixelBounds([[{ x: 1.5, y: 2.2 }, { x: 4.1, y: 2.2 }, { x: 4.1, y: 6.9 }]], 10, 10))
            .toEqual({ left: 1, top: 2, width: 4, height: 5 });
        expect(pixelBounds([[{ x: -5, y: -5 }, { x: 3, y: -5 }, { x: 3, y: 3 }]], 10, 10))
            .toEqual({ left: 0, top: 0, width: 3, height: 3 });
        expect(pixelBounds([[{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }]], 10, 10)).toBeNull();
    });
});
