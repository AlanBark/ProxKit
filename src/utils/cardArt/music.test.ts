import { describe, expect, it } from "vitest";
import { MUSIC_SCATTERED, MUSIC_STAVES, music } from "./music";
import type { Point } from "./types";

const card: Point[] = [{ x: 0, y: 0 }, { x: 63, y: 0 }, { x: 63, y: 88 }, { x: 0, y: 88 }];

/** Level staves 8 mm high - staff spaces of 2 mm - `gap` percent apart. */
const level = (gap: number, seed = 1) => music([card], MUSIC_STAVES, 8, gap, 0, 60, 0, seed);
const SPACE = 2;

/** The staves' lines, top to bottom, each staff's five together: the paths level right across the card. */
function staves(paths: Point[][]): number[][] {
    const ys = paths.filter((path) => {
        const xs = path.map((p) => p.x);
        const ys = path.map((p) => p.y);
        return Math.max(...xs) - Math.min(...xs) > 62.9 && Math.max(...ys) - Math.min(...ys) < 1e-6;
    }).map((line) => line[0].y).sort((a, b) => a - b);
    const found: number[][] = [[ys[0]]];
    for (let i = 1; i < ys.length; i++) {
        if (ys[i] - ys[i - 1] > SPACE + 1e-6) found.push([ys[i]]);
        else found[found.length - 1].push(ys[i]);
    }
    return found;
}

const box = (path: Point[]) => {
    const xs = path.map((p) => p.x);
    const ys = path.map((p) => p.y);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};

/** Stems away from the card's edge: upright lines longer than any accidental's, other than barlines, which run line to line. */
function stems(paths: Point[][], lines: number[]): { x: number; top: number; bottom: number }[] {
    const onLine = (y: number) => lines.some((line) => Math.abs(line - y) < 1e-6);
    return paths.filter((path) => path.length === 2 && Math.abs(path[0].x - path[1].x) < 1e-9)
        .map((path) => ({ x: path[0].x, top: Math.min(path[0].y, path[1].y), bottom: Math.max(path[0].y, path[1].y) }))
        .filter((stem) => stem.bottom - stem.top > 2.85 * SPACE && !(onLine(stem.top) && onLine(stem.bottom)))
        .filter((stem) => stem.x > 5 && stem.x < 58 && stem.top > 5 && stem.bottom < 83);
}

describe("music", () => {
    it("rules staves of five lines a quarter of their height apart, the gap between them as set", () => {
        for (const gap of [150, 50]) {
            const found = staves(level(gap));
            for (const staff of found) {
                for (let i = 1; i < staff.length; i++) expect(staff[i] - staff[i - 1]).toBeCloseTo(SPACE, 6);
            }
            for (let i = 1; i < found.length; i++) {
                expect(found[i][0] - found[i - 1][found[i - 1].length - 1]).toBeCloseTo((gap / 100) * 4 * SPACE, 6);
            }
            // All five lines of every staff but those the card's edge cuts.
            const whole = found.slice(1, -1);
            expect(whole.length).toBeGreaterThanOrEqual(2);
            for (const staff of whole) expect(staff).toHaveLength(5);
        }
    });

    it("puts every stem up, from a head at its foot on its left", () => {
        for (const seed of [1, 2, 3]) {
            const paths = level(150, seed);
            const heads = paths.filter((path) => path.length >= 20).map(box).filter((b) => {
                const w = b.maxX - b.minX;
                const h = b.maxY - b.minY;
                return w > 0.8 * SPACE && w < 1.2 * SPACE && h > 0.5 * SPACE && h < 0.9 * SPACE;
            }).map((b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }));
            const found = stems(paths, staves(paths).flat());
            expect(found.length).toBeGreaterThan(10);
            for (const stem of found) {
                const head = heads.some((h) =>
                    h.x > stem.x - 0.8 * SPACE && h.x < stem.x - 0.3 * SPACE && Math.abs(h.y - stem.bottom) < 0.6 * SPACE);
                expect(head).toBe(true);
            }
        }
    });

    it("keeps the music within the gap, so stems stop short of the staff above", () => {
        for (const gap of [150, 100, 50]) {
            const paths = level(gap);
            const found = staves(paths);
            for (const stem of stems(paths, found.flat())) {
                // Its own staff: the one whose middle line is nearest the head.
                const own = found.reduce((best, staff) =>
                    Math.abs(staff[2] - stem.bottom) < Math.abs(best[2] - stem.bottom) ? staff : best);
                if (own.length < 5) continue;
                expect(stem.top).toBeGreaterThan(own[0] - (gap / 100) * 4 * SPACE);
            }
        }
    });

    it("writes busier music the higher its busyness, and another tune for another variation", () => {
        const calm = music([card], MUSIC_STAVES, 6, 150, 40, 10, 0, 3);
        const busy = music([card], MUSIC_STAVES, 6, 150, 40, 100, 0, 3);
        expect(busy.length).toBeGreaterThan(calm.length);
        expect(music([card], MUSIC_STAVES, 6, 150, 40, 60, 0, 4)).not.toEqual(music([card], MUSIC_STAVES, 6, 150, 40, 60, 0, 5));
    });

    it("scatters notes all over the card, laid out by the variation", () => {
        const notes = music([card], MUSIC_SCATTERED, 6, 150, 40, 60, 0, 1);
        // Something in every 20 mm square of the card.
        const inked = new Set(notes.flat().map((p) => `${Math.floor(p.x / 20)},${Math.floor(p.y / 20)}`));
        for (let x = 0; x < 3; x++) for (let y = 0; y < 4; y++) expect(inked.has(`${x},${y}`)).toBe(true);
        expect(music([card], MUSIC_SCATTERED, 6, 150, 40, 60, 0, 2)).not.toEqual(notes);
    });

    it("fills a whole card quickly enough to redraw as it is edited, at its finest, closest and most waved", () => {
        const started = performance.now();
        expect(music([card], MUSIC_STAVES, 2, 25, 200, 100, 30, 9).length).toBeGreaterThan(500);
        expect(music([card], MUSIC_SCATTERED, 2, 25, 200, 100, 30, 9).length).toBeGreaterThan(500);
        expect(performance.now() - started).toBeLessThan(2000);
    });

    it("draws nothing at no size", () => {
        expect(music([card], MUSIC_STAVES, 0, 150, 40, 60, 0, 1)).toEqual([]);
    });
});
