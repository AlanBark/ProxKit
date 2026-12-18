import { describe, expect, it } from "vitest";
import {
    CARD_ART_FORMAT,
    CARD_ART_VERSION,
    hasUnsaveableImage,
    parseCardArt,
    serializeCardArt,
    type CardArtContent,
} from "./format";
import type { Shape } from "./types";

const shapes: Shape[] = [
    {
        id: "a",
        kind: "area",
        name: "Frame",
        rings: [[{ x: 1, y: 1 }, { x: 62, y: 1, smooth: true }, { x: 62, y: 87 }]],
        fill: { type: "hatch", params: { spacing: 1, angle: 45 } },
        outline: true,
        adjust: { lightness: 40, contrast: -10 },
    },
    {
        id: "l",
        kind: "line",
        name: "Title",
        points: [{ x: 5, y: 5 }, { x: 9, y: 5 }],
        closed: false,
        hidden: true,
    },
];

function content(overrides: Partial<CardArtContent> = {}): CardArtContent {
    return {
        image: { kind: "path", path: "C:/lib/Black Lotus (1AbCdEfGhIjKlMnOpQrStUvWx).png", driveId: "1AbCdEfGhIjKlMnOpQrStUvWx" },
        missingImage: null,
        bleed: 3,
        includeCardOutline: true,
        shapes,
        ...overrides,
    };
}

function edited(mutate: (file: Record<string, unknown>) => void): string {
    const file = JSON.parse(JSON.stringify(serializeCardArt(content())));
    mutate(file);
    return JSON.stringify(file);
}

describe("serializeCardArt", () => {
    it("round-trips through JSON", () => {
        const file = parseCardArt(JSON.stringify(serializeCardArt(content())));
        expect(file.format).toBe(CARD_ART_FORMAT);
        expect(file.version).toBe(CARD_ART_VERSION);
        expect(file.card).toEqual({ width: 63, height: 88 });
        expect(file.shapes).toEqual(shapes);
        expect(file.image).toEqual({
            path: "C:/lib/Black Lotus (1AbCdEfGhIjKlMnOpQrStUvWx).png",
            fileName: "Black Lotus (1AbCdEfGhIjKlMnOpQrStUvWx).png",
            driveId: "1AbCdEfGhIjKlMnOpQrStUvWx",
        });
    });

    it("keeps naming an image that could not be found, until it is replaced", () => {
        const missingImage = { path: "C:/gone.png", fileName: "gone.png" };
        expect(serializeCardArt(content({ image: null, missingImage })).image).toEqual(missingImage);
    });

    it("cannot name an image that only exists in memory", () => {
        expect(hasUnsaveableImage(content({ image: { kind: "blob", url: "blob:x" } }))).toBe(true);
        expect(hasUnsaveableImage(content())).toBe(false);
        expect(hasUnsaveableImage(content({ image: null }))).toBe(false);
    });
});

describe("parseCardArt", () => {
    it("rejects files that are not card art", () => {
        expect(() => parseCardArt("not json")).toThrow(/not readable JSON/);
        expect(() => parseCardArt(JSON.stringify({ format: "proxkit-project", version: 1 }))).toThrow(/not a ProxKit card art/);
    });

    it("refuses files from a newer version rather than half-reading them", () => {
        expect(() => parseCardArt(edited((f) => { f.version = CARD_ART_VERSION + 1; }))).toThrow(/newer version/);
    });

    it("rejects damaged shapes, since autosave would write the damage back", () => {
        expect(() => parseCardArt(edited((f) => {
            (f.shapes as Shape[])[0] = { ...shapes[0], kind: "area", rings: [[{ x: 1, y: 1 }]] } as Shape;
        }))).toThrow(/damaged/);
        expect(() => parseCardArt(edited((f) => {
            (f.shapes as unknown[])[1] = { id: "l", kind: "scribble", name: "x" };
        }))).toThrow(/damaged/);
        expect(() => parseCardArt(edited((f) => {
            (f.shapes as Shape[])[1] = { ...shapes[1], id: "a" };
        }))).toThrow(/damaged/);
        expect(() => parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { fill: unknown }).fill = { type: "hatch", params: { spacing: "wide" } };
        }))).toThrow(/damaged/);
    });

    it("rejects a point whose kind is not true or false", () => {
        expect(() => parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[1] as { points: unknown }).points = [{ x: 1, y: 1, smooth: "yes" }, { x: 2, y: 2 }];
        }))).toThrow(/damaged/);
    });

    it("rejects image settings that are not numbers", () => {
        expect(() => parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { adjust: unknown }).adjust = { lightness: "lots" };
        }))).toThrow(/image settings/);
    });

    it("keeps an area's fill inset, and rejects one below nothing", () => {
        const file = parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { inset: unknown }).inset = 0.25;
        }));
        expect(file.shapes[0]).toMatchObject({ inset: 0.25 });
        expect(() => parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { inset: unknown }).inset = -1;
        }))).toThrow(/damaged/);
    });

    it("keeps image settings it does not know", () => {
        const file = parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { adjust: unknown }).adjust = { lightness: 20, posterize: 4 };
        }));
        expect(file.shapes[0]).toMatchObject({ adjust: { lightness: 20, posterize: 4 } });
    });

    it("turns an early file's smooth shape into one of curve points", () => {
        const file = parseCardArt(edited((f) => {
            f.version = 1;
            Object.assign((f.shapes as Shape[])[1], { smooth: true });
            Object.assign((f.shapes as Shape[])[0], { smooth: false });
        }));
        const [area, line] = file.shapes;
        // A straight line between two ends, which curve points or not are corners.
        expect(line.kind === "line" && line.points).toEqual([{ x: 5, y: 5, smooth: true }, { x: 9, y: 5, smooth: true }]);
        expect("smooth" in line).toBe(false);
        // Not smooth: its points keep whatever they already said.
        expect(area.kind === "area" && area.rings[0].map((v) => !!v.smooth)).toEqual([false, true, false]);
        expect("smooth" in area).toBe(false);
    });

    it("gives a version 1 file's curve points the handles that draw the curves it drew", () => {
        const file = parseCardArt(edited((f) => {
            f.version = 1;
        }));
        const ring = file.shapes[0].kind === "area" ? file.shapes[0].rings[0] : [];
        // The curve point bends the path through it, in line.
        const { handleIn, handleOut } = ring[1];
        expect(handleIn && handleOut).toBeTruthy();
        expect(Math.abs(handleIn!.x * handleOut!.y - handleIn!.y * handleOut!.x)).toBeLessThan(0.01);
        // The corners either side leave towards it a third of the way, as the curve did.
        expect(ring[0].handleOut).toEqual({ x: 20.333, y: 0 });
        expect(ring[2].handleIn).toEqual({ x: 0, y: -28.667 });
        // The side back from the last corner to the first was straight, and still is.
        expect(ring[2].handleOut).toBeUndefined();
        expect(ring[0].handleIn).toBeUndefined();
    });

    it("keeps a shape's group, and rejects one that is not a name", () => {
        const file = parseCardArt(edited((f) => {
            Object.assign((f.shapes as Shape[])[1], { group: "Text 1" });
        }));
        expect(file.shapes[1].group).toBe("Text 1");
        expect(() => parseCardArt(edited((f) => {
            Object.assign((f.shapes as Shape[])[1], { group: 3 });
        }))).toThrow(/damaged/);
    });

    it("rejects a handle that is not a point", () => {
        expect(() => parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[1] as { points: unknown }).points = [{ x: 1, y: 1, handleOut: { x: "far" } }, { x: 2, y: 2 }];
        }))).toThrow(/damaged/);
    });

    it("keeps a fill type it does not know", () => {
        const file = parseCardArt(edited((f) => {
            ((f.shapes as Shape[])[0] as { fill: unknown }).fill = { type: "stipple", params: { density: 3 } };
        }));
        expect(file.shapes[0]).toMatchObject({ fill: { type: "stipple", params: { density: 3 } } });
    });
});
