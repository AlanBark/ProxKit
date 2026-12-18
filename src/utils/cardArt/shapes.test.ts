import { describe, expect, it } from "vitest";
import { CARD_RING } from "./card";
import { areaFillPaths } from "./patterns";
import { AREA_COLOURS, areaColours, backgroundFor, createArea, nextAreaColour, nextGroupName } from "./shapes";
import type { AreaShape, LineShape } from "./types";

const stroke = (id: string, group?: string, name = id): LineShape => ({
    id, kind: "line", name, group, closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
});

describe("nextGroupName", () => {
    it("numbers on from groups, and from shapes named the same way before groups", () => {
        expect(nextGroupName("Text", [])).toBe("Text 1");
        expect(nextGroupName("Text", [stroke("a", "Text 2"), stroke("b", undefined, "Text 7")])).toBe("Text 8");
        expect(nextGroupName("Group", [stroke("a", "Text 2")])).toBe("Group 1");
    });
});

describe("backgroundFor", () => {
    const tower: AreaShape = {
        id: "tower",
        kind: "area",
        name: "Tower",
        rings: [
            [{ x: 20, y: 20 }, { x: 40, y: 20, handleOut: { x: 0, y: 5 }, smooth: true }, { x: 40, y: 60 }, { x: 20, y: 60 }],
            [{ x: 25, y: 30 }, { x: 35, y: 30 }, { x: 35, y: 40 }, { x: 25, y: 40 }],
        ],
        fill: { type: "none", params: {} },
        outline: true,
    };

    it("is the card with the areas cut out of it, their holes back in, and no outline of its own", () => {
        const background = backgroundFor([tower], [tower]);
        expect(background).toMatchObject({ kind: "area", name: "Background 1", outline: false, fill: { type: "hatch" } });
        expect(background.colour).not.toBe(AREA_COLOURS[0]);
        expect(background.rings).toEqual([[...CARD_RING], ...tower.rings]);
    });

    it("leaves out where areas overlap, as well as each of them", () => {
        const square = (x: number, y: number): AreaShape => ({
            ...tower,
            id: `${x}`,
            rings: [[{ x, y }, { x: x + 10, y }, { x: x + 10, y: y + 10 }, { x, y: y + 10 }]],
        });
        const [left, right] = [square(10, 10), square(15, 15)];
        const background = backgroundFor([left, right], [left, right]);
        // The card, and one outline round both.
        expect(background.rings).toHaveLength(2);
        const lines = areaFillPaths({ ...background, fill: { type: "hatch", params: { spacing: 0.5, angle: 0 } } });
        // No pen line crosses where they overlap, (15-20, 15-20), nor either square.
        for (const line of lines) {
            const [a, b] = [line[0].x, line[1].x].sort((m, n) => m - n);
            const y = line[0].y;
            if (y > 10.01 && y < 19.99) expect(b <= 10.001 || a >= 19.999).toBe(true);
            if (y > 15.01 && y < 24.99) expect(b <= 15.001 || a >= 24.999).toBe(true);
        }
    });

    it("gives back the areas' own rings when made of a background again", () => {
        const background = backgroundFor([tower], [tower]);
        expect(backgroundFor([background], [tower, background]).rings).toEqual(tower.rings);
    });

    it("fills only round the areas, and only on the card", () => {
        // A tower running off the top of the card, into the bleed.
        const tall: AreaShape = { ...tower, rings: [[{ x: 20, y: -5 }, { x: 40, y: -5 }, { x: 40, y: 60 }, { x: 20, y: 60 }]] };
        const background = backgroundFor([tall], [tall]);
        const lines = areaFillPaths({ ...background, fill: { type: "hatch", params: { spacing: 1, angle: 0 } } });
        expect(lines.length).toBeGreaterThan(50);
        for (const line of lines) {
            for (const p of line) expect(p.y).toBeGreaterThanOrEqual(-1e-9);
            // Nothing across the tower.
            const middle = { x: (line[0].x + line[1].x) / 2, y: line[0].y };
            if (middle.y > 0 && middle.y < 60) expect(middle.x < 20 || middle.x > 40).toBe(true);
        }
    });
});

describe("area colours", () => {
    it("gives each new area a colour not yet in use", () => {
        const first = createArea([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], []);
        const second = createArea([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], [first]);
        expect(first.colour).toBe(AREA_COLOURS[0]);
        expect(second.colour).toBe(AREA_COLOURS[1]);
        // Filled, without an outline, until asked for one.
        expect(first.outline).toBe(false);
        // Once all are used, the least used comes round again.
        const all = AREA_COLOURS.map((colour, i) => ({ ...first, id: `${i}`, colour }));
        expect(nextAreaColour([...all, { ...first, id: "x", colour: AREA_COLOURS[0] }])).toBe(AREA_COLOURS[1]);
    });

    it("shows areas from before colours in ones not otherwise used", () => {
        const plain = createArea([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], []);
        delete plain.colour;
        const coloured = { ...plain, id: "c", colour: AREA_COLOURS[0] };
        const colours = areaColours([coloured, { ...plain, id: "p" }, { ...plain, id: "q" }]);
        expect(colours.get("c")).toBe(AREA_COLOURS[0]);
        expect(colours.get("p")).toBe(AREA_COLOURS[1]);
        expect(colours.get("q")).toBe(AREA_COLOURS[2]);
    });
});
