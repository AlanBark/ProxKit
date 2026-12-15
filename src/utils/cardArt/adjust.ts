import type { AreaShape, ImageAdjust } from "./types";

/**
 * Image adjustments: changes an area makes to the card image underneath it -
 * lightening the art under a pen fill so the ink stands out, say.
 *
 * Unlike fills these change the printed card, not the pen. Each adjustment is
 * a colour matrix in the layout SVG's feColorMatrix takes, so the editor
 * previews them with an SVG filter and the exported image gets exactly the
 * same numbers applied to its pixels. A new adjustment is one more registry
 * entry, as a new pattern is.
 */

/** Rows R, G, B, A of [r, g, b, a, offset], colours in 0..1 - feColorMatrix's layout. */
export type ColorMatrix = readonly number[];

export interface AdjustmentDefinition {
    key: string;
    label: string;
    description: string;
    /** The matrix for a setting from -100 to 100. 0 must change nothing. */
    matrix: (amount: number) => ColorMatrix;
}

export const ADJUST_MIN = -100;
export const ADJUST_MAX = 100;
/** How far one press of Lighter or Darker moves the lightness, in percent. */
export const LIGHTNESS_STEP = 10;
export const LIGHTNESS = "lightness";

const IDENTITY: ColorMatrix = [
    1, 0, 0, 0, 0,
    0, 1, 0, 0, 0,
    0, 0, 1, 0, 0,
    0, 0, 0, 1, 0,
];

/** Each colour channel scaled, then offset. Alpha untouched. */
function scaleAndOffset(scale: number, offset: number): ColorMatrix {
    return [
        scale, 0, 0, 0, offset,
        0, scale, 0, 0, offset,
        0, 0, scale, 0, offset,
        0, 0, 0, 1, 0,
    ];
}

/** SVG's own saturate matrix: 0 is grey, 1 leaves colours alone, above 1 strengthens them. */
function saturate(s: number): ColorMatrix {
    return [
        0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0, 0,
        0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0, 0,
        0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0, 0,
        0, 0, 0, 1, 0,
    ];
}

/**
 * Every adjustment, in the order they are applied.
 *
 * Lightness comes last so its ends are absolute: fully lightened is white and
 * fully darkened is black, whatever contrast and saturation are set to.
 */
export const ADJUSTMENTS: readonly AdjustmentDefinition[] = [
    {
        key: "contrast",
        label: "Contrast",
        description: "Spreads the tones apart, or flattens them towards grey",
        matrix: (amount) => {
            const c = 1 + amount / 100;
            return scaleAndOffset(c, 0.5 * (1 - c));
        },
    },
    {
        key: "saturation",
        label: "Saturation",
        description: "Stronger colour, or less of it - down to greyscale",
        matrix: (amount) => saturate(1 + amount / 100),
    },
    {
        key: LIGHTNESS,
        label: "Lighten / darken",
        // A fade towards white or black, like printing with less ink or more:
        // lightened, black becomes grey; darkened, white does.
        description: "Fades the art towards white, or towards black",
        matrix: (amount) => {
            const k = amount / 100;
            return k >= 0 ? scaleAndOffset(1 - k, k) : scaleAndOffset(1 + k, 0);
        },
    },
];

export function getAdjustment(key: string): AdjustmentDefinition | undefined {
    return ADJUSTMENTS.find((adjustment) => adjustment.key === key);
}

function clampAmount(amount: number): number {
    return Math.min(ADJUST_MAX, Math.max(ADJUST_MIN, amount));
}

/** The setting for `key`, or 0 when it is unset or unreadable. */
export function adjustValue(adjust: ImageAdjust | undefined, key: string): number {
    const value = adjust?.[key];
    return typeof value === "number" && Number.isFinite(value) ? clampAmount(value) : 0;
}

/** Whether any adjustment this build knows would change the image. */
export function changesImage(adjust: ImageAdjust | undefined): boolean {
    return ADJUSTMENTS.some((adjustment) => adjustValue(adjust, adjustment.key) !== 0);
}

/** The matrix that applies `first` and then `second`. */
function then(first: ColorMatrix, second: ColorMatrix): ColorMatrix {
    const out: number[] = [];
    for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 5; col++) {
            let sum = col === 4 ? second[row * 5 + 4] : 0;
            for (let k = 0; k < 4; k++) sum += second[row * 5 + k] * first[k * 5 + col];
            out.push(sum);
        }
    }
    return out;
}

/** One matrix that applies every adjustment in turn. */
export function adjustmentMatrix(adjust: ImageAdjust | undefined): ColorMatrix {
    let matrix = IDENTITY;
    for (const adjustment of ADJUSTMENTS) {
        const amount = adjustValue(adjust, adjustment.key);
        if (amount !== 0) matrix = then(matrix, adjustment.matrix(amount));
    }
    return matrix;
}

/** A matrix as feColorMatrix's `values` attribute. */
export function matrixValues(matrix: ColorMatrix): string {
    return matrix.map((value) => Number(value.toFixed(6))).join(" ");
}

/**
 * The adjustments with one setting changed, in whole percent.
 *
 * A setting back at 0 is dropped, and the adjustments with it once none are
 * left, so an area that changes nothing carries nothing. Settings this build
 * does not know are kept.
 */
export function withAdjustment(
    adjust: ImageAdjust | undefined,
    key: string,
    amount: number
): ImageAdjust | undefined {
    const next: ImageAdjust = { ...adjust };
    const value = clampAmount(Math.round(amount));
    if (value === 0) delete next[key];
    else next[key] = value;
    return Object.keys(next).length > 0 ? next : undefined;
}

/** The area with these adjustments, or with none at all when given none. */
export function withImageAdjust(area: AreaShape, adjust: ImageAdjust | undefined): AreaShape {
    if (adjust === area.adjust) return area;
    const next: AreaShape = { ...area, adjust };
    if (!adjust) delete next.adjust;
    return next;
}

/** One step lighter or darker - or the same adjustments, at the end of the range. */
export function stepLightness(
    adjust: ImageAdjust | undefined,
    direction: "lighter" | "darker"
): ImageAdjust | undefined {
    const current = adjustValue(adjust, LIGHTNESS);
    const next = clampAmount(current + (direction === "lighter" ? LIGHTNESS_STEP : -LIGHTNESS_STEP));
    return next === current ? adjust : withAdjustment(adjust, LIGHTNESS, next);
}

/** A rectangle of whole pixels. */
export interface PixelRegion {
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * The pixels of a `width` x `height` image that `rings` (in pixels) could
 * touch, or null when they miss the image entirely.
 */
export function pixelBounds(
    rings: readonly { x: number; y: number }[][],
    width: number,
    height: number
): PixelRegion | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ring of rings) {
        for (const p of ring) {
            minX = Math.min(minX, p.x);
            minY = Math.min(minY, p.y);
            maxX = Math.max(maxX, p.x);
            maxY = Math.max(maxY, p.y);
        }
    }
    const left = Math.max(0, Math.floor(minX));
    const top = Math.max(0, Math.floor(minY));
    const right = Math.min(width, Math.ceil(maxX));
    const bottom = Math.min(height, Math.ceil(maxY));
    if (!(right > left && bottom > top)) return null;
    return { left, top, width: right - left, height: bottom - top };
}

/**
 * Applies `matrix` to the pixels of `source` under a mask, blending the result
 * into `target` by the mask's coverage so anti-aliased edges stay smooth.
 *
 * Both images are RGBA, `imageWidth` pixels wide. `mask` is RGBA covering just
 * `region`, and only its alpha is read. `source` should be the untouched image:
 * every area adjusts the original pixels, and a later area over an earlier one
 * replaces it there - the way the editor's preview layers them.
 */
export function blendAdjusted(
    target: Uint8ClampedArray,
    source: Uint8ClampedArray,
    imageWidth: number,
    mask: Uint8ClampedArray,
    region: PixelRegion,
    matrix: ColorMatrix
): void {
    const m = matrix;
    const channel = (value: number) => Math.min(255, Math.max(0, value * 255));

    for (let y = 0; y < region.height; y++) {
        for (let x = 0; x < region.width; x++) {
            const coverage = mask[(y * region.width + x) * 4 + 3];
            if (coverage === 0) continue;

            const i = ((region.top + y) * imageWidth + region.left + x) * 4;
            const r = source[i] / 255;
            const g = source[i + 1] / 255;
            const b = source[i + 2] / 255;
            const a = source[i + 3] / 255;
            const w = coverage / 255;

            // Clamped before blending, as the filter clamps before compositing.
            // Alpha is left alone: no adjustment changes transparency.
            const outR = channel(m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4]);
            const outG = channel(m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9]);
            const outB = channel(m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14]);
            target[i] = target[i] + (outR - target[i]) * w;
            target[i + 1] = target[i + 1] + (outG - target[i + 1]) * w;
            target[i + 2] = target[i + 2] + (outB - target[i + 2]) * w;
        }
    }
}
