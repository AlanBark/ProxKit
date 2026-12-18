import { invoke } from "@tauri-apps/api/core";
import { CARD_DIMENSIONS } from "../../types/card";
import type { FoundText } from "../../types/generated/FoundText";
import type { ImagePoint } from "../../types/generated/ImagePoint";
import type { TracedPoint } from "../../types/generated/TracedPoint";
import type { TracedText } from "../../types/generated/TracedText";
import { canLoop, makeVertex, roundPoint } from "./geometry";
import { nextGroupName } from "./shapes";
import type { LineShape, Point, Shape, Vertex } from "./types";

/**
 * Text tracing: the Rust side finds the words on the card image, the user
 * deletes the ones they do not want, and the Rust side traces the centre lines
 * of the letters in the rest.
 *
 * Rust works in the image's pixels. Here they are put on the card, the image
 * being stretched over the card and its bleed exactly as the editor draws it.
 */

/** A word found on the card, as a box in the image's pixels. */
export interface TextWord {
    id: string;
    /** The four corners of its box, going round it. */
    corners: ImagePoint[];
    /** Which line of text it is on, in reading order. */
    line: number;
}

/** An image's size in pixels, which found and traced points are measured in. */
export interface ImageSize {
    width: number;
    height: number;
}

export function findCardText(path: string): Promise<FoundText> {
    return invoke<FoundText>("find_card_text", { path });
}

/**
 * Traces the letters in `words`, for a pen whose line is `penWidth` image
 * pixels wide: strokes' tips stop where its ink would run past the letter.
 * Each stroke comes back as a pen-tool path straying at most `deviation`
 * image pixels from the letter's centre line.
 */
export function traceCardText(path: string, words: TextWord[], penWidth: number, deviation: number): Promise<TracedText> {
    return invoke<TracedText>("trace_card_text", { path, words: words.map((word) => word.corners), penWidth, deviation });
}

/** How many of the image's pixels a length on the card covers. */
export function cardToImageLength(mm: number, size: ImageSize, bleed: number): number {
    return (mm * size.width) / (CARD_DIMENSIONS.width + 2 * bleed);
}

/** Where a point in the image falls on the card, in mm. */
export function imageToCard(point: ImagePoint, size: ImageSize, bleed: number): Point {
    // Multiplying before dividing keeps whole numbers whole.
    return {
        x: (point.x * (CARD_DIMENSIONS.width + 2 * bleed)) / size.width - bleed,
        y: (point.y * (CARD_DIMENSIONS.height + 2 * bleed)) / size.height - bleed,
    };
}

/**
 * Where a point on the card, in mm, falls in the image, as fractions of the
 * image's width and height - which are known without knowing its pixels.
 */
export function cardToImageFraction(point: Point, bleed: number): Point {
    return {
        x: (point.x + bleed) / (CARD_DIMENSIONS.width + 2 * bleed),
        y: (point.y + bleed) / (CARD_DIMENSIONS.height + 2 * bleed),
    };
}

/** Anchors from the Rust side, in image pixels, as a path's vertices on the card. */
export function tracedVertices(points: TracedPoint[], size: ImageSize, bleed: number): Vertex[] {
    return points.map((point) => {
        const at = roundPoint(imageToCard(point, size, bleed));
        const offset = (handle: ImagePoint | null) => {
            if (!handle) return undefined;
            const end = imageToCard(handle, size, bleed);
            return { x: end.x - at.x, y: end.y - at.y };
        };
        return makeVertex(at, { handleIn: offset(point.handleIn), handleOut: offset(point.handleOut), smooth: point.smooth });
    });
}

/** The middle of a word's box on the card. */
export function wordCentre(word: TextWord, size: ImageSize, bleed: number): Point {
    const points = word.corners.map((corner) => imageToCard(corner, size, bleed));
    return {
        x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
        y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
}

function onCard(point: Point): boolean {
    return point.x >= 0 && point.y >= 0 && point.x <= CARD_DIMENSIONS.width && point.y <= CARD_DIMENSIONS.height;
}

/**
 * The words to review. Anything whose middle is out in the bleed is left out -
 * it is trimmed off, and what the detector finds there is mostly the edge of
 * the artwork.
 */
export function wordsOnCard(found: FoundText, bleed: number): TextWord[] {
    return found.words
        .map((word, index) => ({ id: `word-${index}`, corners: word.corners, line: word.line }))
        .filter((word) => onCard(wordCentre(word, found, bleed)));
}

/** The words whose middle is inside the rectangle between two corners, in card mm. */
export function wordsInRect(words: TextWord[], size: ImageSize, bleed: number, a: Point, b: Point): string[] {
    const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return words
        .filter((word) => {
            const centre = wordCentre(word, size, bleed);
            return centre.x >= left && centre.x <= right && centre.y >= top && centre.y <= bottom;
        })
        .map((word) => word.id);
}

/**
 * The traced strokes as lines on the card, in reading order, each line of
 * text in a group of its own - "Text 1", "Text 2" and on, after any already
 * in `shapes` - its strokes "Stroke 1", "Stroke 2" and on.
 */
export function tracedLines(traced: TracedText, bleed: number, shapes: Shape[]): LineShape[] {
    const lines: LineShape[] = [];
    for (const strokes of traced.words) {
        const group = nextGroupName("Text", [...shapes, ...lines]);
        let number = 1;
        for (const stroke of strokes) {
            const points = tracedVertices(stroke.points, traced, bleed);
            if (points.length < 2) continue;
            lines.push({
                id: crypto.randomUUID(),
                kind: "line",
                name: `Stroke ${number++}`,
                group,
                points,
                closed: stroke.closed && canLoop(points),
            });
        }
    }
    return lines;
}
