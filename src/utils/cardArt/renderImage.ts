import { adjustmentMatrix, blendAdjusted, changesImage, pixelBounds, type PixelRegion } from "./adjust";
import { shapePaths } from "./geometry";
import type { AreaShape, Point, Shape } from "./types";

export type ImageType = "image/png" | "image/jpeg";

export interface RenderImageInput {
    url: string;
    /**
     * True for a URL on another origin - asset:// is one - which has to be
     * fetched with CORS, or the canvas is tainted and its pixels unreadable.
     */
    crossOrigin: boolean;
    /** Bleed in mm around the card in the image. */
    bleed: number;
    cardWidth: number;
    cardHeight: number;
    shapes: Shape[];
    type: ImageType;
}

/** The areas that change the image, in drawing order: visible, with a setting that does something. */
export function adjustingAreas(shapes: Shape[]): AreaShape[] {
    return shapes.filter((shape): shape is AreaShape =>
        shape.kind === "area" && !shape.hidden && changesImage(shape.adjust));
}

function loadImage(url: string, crossOrigin: boolean): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        if (crossOrigin) image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("The card image could not be loaded."));
        image.src = url;
    });
}

/** The area's coverage of each pixel in `region`, as RGBA with the coverage in alpha. */
function rasterize(rings: Point[][], region: PixelRegion): Uint8ClampedArray {
    const canvas = document.createElement("canvas");
    canvas.width = region.width;
    canvas.height = region.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the image.");

    context.translate(-region.left, -region.top);
    context.beginPath();
    for (const ring of rings) {
        if (ring.length === 0) continue;
        context.moveTo(ring[0].x, ring[0].y);
        for (let i = 1; i < ring.length; i++) context.lineTo(ring[i].x, ring[i].y);
        context.closePath();
    }
    context.fillStyle = "#ffffff";
    // Even-odd, as everywhere else, so holes stay untouched.
    context.fill("evenodd");
    return context.getImageData(0, 0, region.width, region.height).data;
}

function toDataUrl(canvas: HTMLCanvasElement, type: ImageType): Promise<string> {
    return new Promise((resolve, reject) => {
        // toBlob encodes off the main thread; toDataURL would freeze the
        // editor for the second or so a full-size PNG takes.
        canvas.toBlob((blob) => {
            if (!blob) {
                reject(new Error("Could not encode the image."));
                return;
            }
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error("Could not encode the image."));
            reader.readAsDataURL(blob);
        }, type, type === "image/jpeg" ? 0.95 : undefined);
    });
}

/**
 * The card image with every area's adjustments applied, as a data URL.
 *
 * Full resolution and with its bleed, so it prints exactly as the original
 * would have. Areas are in card millimetres with the image spanning the card
 * plus its bleed on every side - the same mapping the editor draws with.
 */
export async function renderAdjustedImage(input: RenderImageInput): Promise<string> {
    const image = await loadImage(input.url, input.crossOrigin);
    const width = image.naturalWidth;
    const height = image.naturalHeight;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not prepare the image.");
    context.drawImage(image, 0, 0);

    const areas = adjustingAreas(input.shapes);
    if (areas.length > 0) {
        const pixels = context.getImageData(0, 0, width, height);
        const original = new Uint8ClampedArray(pixels.data);
        const scaleX = width / (input.cardWidth + 2 * input.bleed);
        const scaleY = height / (input.cardHeight + 2 * input.bleed);

        for (const area of areas) {
            const rings = shapePaths(area).map((ring) => ring.map((p) => ({
                x: (p.x + input.bleed) * scaleX,
                y: (p.y + input.bleed) * scaleY,
            })));
            const region = pixelBounds(rings, width, height);
            if (!region) continue;
            blendAdjusted(pixels.data, original, width, rasterize(rings, region), region, adjustmentMatrix(area.adjust));
        }
        context.putImageData(pixels, 0, 0);
    }

    return toDataUrl(canvas, input.type);
}
