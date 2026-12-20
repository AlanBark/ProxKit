import { describe, expect, it } from "vitest";
import { MUSIC_SCATTERED, MUSIC_STAVES, music } from "./music";
import type { Point } from "./types";

const card: Point[] = [{ x: 0, y: 0 }, { x: 63, y: 0 }, { x: 63, y: 88 }, { x: 0, y: 88 }];

describe("music", () => {
    it("rules staves of five lines a quarter of their height apart", () => {
        // Level, with no wave: the staff lines are the paths right across the card.
        const lines = music([card], MUSIC_STAVES, 8, 0, 60, 0, 1).filter((path) => {
            const xs = path.map((p) => p.x);
            const ys = path.map((p) => p.y);
            return Math.max(...xs) - Math.min(...xs) > 62.9 && Math.max(...ys) - Math.min(...ys) < 1e-6;
        });
        const ys = lines.map((line) => line[0].y).sort((a, b) => a - b);
        // Two millimetres between a staff's lines; between staves, the rest
        // of ten staff spaces from one middle line to the next.
        const staves: number[][] = [[ys[0]]];
        for (let i = 1; i < ys.length; i++) {
            const gap = ys[i] - ys[i - 1];
            if (Math.abs(gap - 12) < 1e-6) staves.push([ys[i]]);
            else {
                expect(gap).toBeCloseTo(2, 6);
                staves[staves.length - 1].push(ys[i]);
            }
        }
        // All five lines of every staff but those the card's edge cuts.
        const whole = staves.slice(1, -1);
        expect(whole.length).toBeGreaterThanOrEqual(2);
        for (const staff of whole) expect(staff).toHaveLength(5);
    });

    it("writes busier music the higher its busyness, and another tune for another variation", () => {
        const calm = music([card], MUSIC_STAVES, 6, 40, 10, 0, 3);
        const busy = music([card], MUSIC_STAVES, 6, 40, 100, 0, 3);
        expect(busy.length).toBeGreaterThan(calm.length);
        expect(music([card], MUSIC_STAVES, 6, 40, 60, 0, 4)).not.toEqual(music([card], MUSIC_STAVES, 6, 40, 60, 0, 5));
    });

    it("scatters notes all over the card, laid out by the variation", () => {
        const notes = music([card], MUSIC_SCATTERED, 6, 40, 60, 0, 1);
        // Something in every 20 mm square of the card.
        const inked = new Set(notes.flat().map((p) => `${Math.floor(p.x / 20)},${Math.floor(p.y / 20)}`));
        for (let x = 0; x < 3; x++) for (let y = 0; y < 4; y++) expect(inked.has(`${x},${y}`)).toBe(true);
        expect(music([card], MUSIC_SCATTERED, 6, 40, 60, 0, 2)).not.toEqual(notes);
    });

    it("fills a whole card quickly enough to redraw as it is edited, at its finest and most waved", () => {
        const started = performance.now();
        expect(music([card], MUSIC_STAVES, 4, 100, 100, 30, 9).length).toBeGreaterThan(200);
        expect(music([card], MUSIC_SCATTERED, 4, 100, 100, 30, 9).length).toBeGreaterThan(100);
        expect(performance.now() - started).toBeLessThan(2000);
    });

    it("draws nothing at no size", () => {
        expect(music([card], MUSIC_STAVES, 0, 40, 60, 0, 1)).toEqual([]);
    });
});
