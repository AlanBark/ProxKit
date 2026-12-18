import { describe, expect, it } from "vitest";
import type { FoundText } from "../../types/generated/FoundText";
import type { TracedText } from "../../types/generated/TracedText";
import { imageToCard, tracedLines, wordsInRect, wordsOnCard } from "./cardText";
import type { Shape } from "./types";

/** An image of a 63 x 88 card with 3mm bleed at 10 pixels per mm. */
const SIZE = { width: 690, height: 940 };
const BLEED = 3;

/** A word's box, from its top-left corner in card mm and its size in pixels. */
function boxAt(x: number, y: number, width = 40, height = 20) {
    const left = (x + BLEED) * 10;
    const top = (y + BLEED) * 10;
    return [
        { x: left, y: top },
        { x: left + width, y: top },
        { x: left + width, y: top + height },
        { x: left, y: top + height },
    ];
}

describe("imageToCard", () => {
    it("places the image over the card and its bleed, as the editor draws it", () => {
        expect(imageToCard({ x: 0, y: 0 }, SIZE, BLEED)).toEqual({ x: -3, y: -3 });
        expect(imageToCard({ x: 30, y: 30 }, SIZE, BLEED)).toEqual({ x: 0, y: 0 });
        expect(imageToCard({ x: 690, y: 940 }, SIZE, BLEED)).toEqual({ x: 66, y: 91 });
    });

    it("stretches an image that is not quite the card's shape the same way the editor does", () => {
        const wide = { width: 1380, height: 940 };
        expect(imageToCard({ x: 690, y: 470 }, wide, BLEED)).toEqual({ x: 31.5, y: 44 });
    });
});

describe("wordsOnCard", () => {
    it("keeps the words on the card in reading order and leaves out those in the bleed", () => {
        const found: FoundText = {
            ...SIZE,
            words: [
                { corners: boxAt(5, 5), line: 0 },
                { corners: boxAt(-2.9, 40, 10, 10), line: 1 },
                { corners: boxAt(10, 70), line: 2 },
            ],
        };
        const words = wordsOnCard(found, BLEED);
        expect(words.map((word) => word.line)).toEqual([0, 2]);
        expect(new Set(words.map((word) => word.id)).size).toBe(2);
    });
});

describe("wordsInRect", () => {
    it("takes in the words whose middle is inside, whichever way the box was dragged", () => {
        const found: FoundText = {
            ...SIZE,
            words: [
                { corners: boxAt(5, 5), line: 0 },
                { corners: boxAt(20, 5), line: 0 },
                { corners: boxAt(5, 60), line: 1 },
            ],
        };
        const words = wordsOnCard(found, BLEED);
        const [first, second] = words.map((word) => word.id);
        // The first two words' middles are at y 6; the second's at x 22.
        expect(wordsInRect(words, SIZE, BLEED, { x: 0, y: 0 }, { x: 30, y: 10 })).toEqual([first, second]);
        expect(wordsInRect(words, SIZE, BLEED, { x: 21, y: 10 }, { x: 0, y: 0 })).toEqual([first]);
        expect(wordsInRect(words, SIZE, BLEED, { x: 40, y: 40 }, { x: 50, y: 50 })).toEqual([]);
    });
});

describe("tracedLines", () => {
    const corner = (x: number, y: number) => ({ x, y, handleIn: null, handleOut: null, smooth: false });
    const traced: TracedText = {
        ...SIZE,
        words: [
            [
                { points: [corner(30, 30), corner(130, 30)], closed: false },
                {
                    // An O: two smooth anchors, handles out either side.
                    points: [
                        { x: 200, y: 200, handleIn: { x: 200, y: 220 }, handleOut: { x: 200, y: 180 }, smooth: true },
                        { x: 240, y: 200, handleIn: { x: 240, y: 180 }, handleOut: { x: 240, y: 220 }, smooth: true },
                    ],
                    closed: true,
                },
            ],
            [{ points: [corner(300, 300)], closed: false }],
            [{ points: [corner(40, 30), corner(40.04, 50.0004)], closed: false }],
        ],
    };

    it("makes a line on the card for each stroke, in order, numbered on from any already there", () => {
        const existing = [{ id: "a", kind: "line", name: "Text 4", points: [], closed: false }] as Shape[];
        const lines = tracedLines(traced, BLEED, existing);

        // Each line of text is a group, numbered on; the one-point stroke is not a line.
        expect(lines.map((line) => line.group)).toEqual(["Text 5", "Text 5", "Text 6"]);
        expect(lines.map((line) => line.name)).toEqual(["Stroke 1", "Stroke 2", "Stroke 1"]);
        expect(lines[0]).toMatchObject({ kind: "line", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] });
        expect(lines[0].points[0]).toEqual({ x: 0, y: 0 });
        // Handles come over as offsets from their anchors, in mm on the card.
        expect(lines[1].closed).toBe(true);
        expect(lines[1].points).toEqual([
            { x: 17, y: 17, handleIn: { x: 0, y: 2 }, handleOut: { x: 0, y: -2 }, smooth: true },
            { x: 21, y: 17, handleIn: { x: 0, y: -2 }, handleOut: { x: 0, y: 2 }, smooth: true },
        ]);
        // Rounded as hand-placed points are.
        expect(lines[2].points[1]).toEqual({ x: 1.004, y: 2 });
        expect(new Set(lines.map((line) => line.id)).size).toBe(3);
    });
});
