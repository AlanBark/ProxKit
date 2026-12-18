import { describe, expect, it } from "vitest";
import { CARD_ART_LAYERS, dxfFileName, dxfParts, generateCardArtDxf } from "./dxf";
import { AREA_COLOURS } from "./shapes";
import type { AreaShape, LineShape, Shape } from "./types";

const CARD = { cardWidth: 63, cardHeight: 88 };

interface Polyline {
    layer: string;
    closed: boolean;
    points: { x: number; y: number }[];
}

/** Reads back the LWPOLYLINE entities a DXF string contains. */
function polylines(dxf: string): Polyline[] {
    const codes = dxf.split("\n");
    const result: Polyline[] = [];
    let current: Polyline | null = null;
    for (let i = 0; i + 1 < codes.length; i += 2) {
        const code = codes[i].trim();
        const value = codes[i + 1].trim();
        if (code === "0") {
            current = value === "LWPOLYLINE" ? { layer: "", closed: false, points: [] } : null;
            if (current) result.push(current);
        } else if (current) {
            if (code === "8") current.layer = value;
            if (code === "70") current.closed = value === "1";
            if (code === "10") current.points.push({ x: Number(value), y: NaN });
            if (code === "20") current.points[current.points.length - 1].y = Number(value);
        }
    }
    return result;
}

const line: LineShape = {
    id: "l",
    kind: "line",
    name: "Line 1",
    points: [{ x: 5, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 30 }],
    closed: false,
};

const box: AreaShape = {
    id: "a",
    kind: "area",
    name: "Area 1",
    rings: [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 20 }, { x: 10, y: 20 }]],
    fill: { type: "hatch", params: { spacing: 2, angle: 0 } },
    outline: true,
};

function dxfOf(shapes: Shape[], includeCardOutline = false): string {
    return generateCardArtDxf({ ...CARD, shapes, includeCardOutline });
}

describe("generateCardArtDxf", () => {
    it("is a complete DXF in millimetres", () => {
        const dxf = dxfOf([line]);
        expect(dxf.startsWith("0\nSECTION\n2\nHEADER")).toBe(true);
        expect(dxf).toContain("$INSUNITS\n70\n4");
        expect(dxf.endsWith("0\nENDSEC\n0\nEOF")).toBe(true);
    });

    it("flips y, so the top of the card is the top of the drawing", () => {
        const [path] = polylines(dxfOf([line]));
        // Card y = 10 is 10 mm below the top edge; DXF measures up from the bottom.
        expect(path.points).toEqual([{ x: 5, y: 78 }, { x: 20, y: 78 }, { x: 20, y: 58 }]);
        expect(path.closed).toBe(false);
        expect(path.layer).toBe(CARD_ART_LAYERS.line);
    });

    it("writes an area's fill and then its closed outline", () => {
        const paths = polylines(dxfOf([box]));
        const fill = paths.filter((p) => p.layer === CARD_ART_LAYERS.areaFill);
        const outline = paths.filter((p) => p.layer === CARD_ART_LAYERS.areaOutline);

        expect(fill.map((p) => p.points[0].y)).toEqual([78, 76, 74, 72, 70]);
        expect(fill.every((p) => !p.closed && p.points.length === 2)).toBe(true);
        expect(outline).toHaveLength(1);
        expect(outline[0].closed).toBe(true);
        expect(paths.indexOf(outline[0])).toBe(paths.length - 1);
    });

    it("fills an area only where the areas on top of it leave it showing, as the canvas does", () => {
        // A box drawn after, over the right half.
        const over: AreaShape = {
            ...box,
            id: "b",
            rings: [[{ x: 20, y: 5 }, { x: 40, y: 5 }, { x: 40, y: 25 }, { x: 20, y: 25 }]],
            fill: { type: "none", params: {} },
        };
        const fill = polylines(dxfOf([box, over])).filter((p) => p.layer === CARD_ART_LAYERS.areaFill);
        expect(fill.length).toBeGreaterThan(0);
        for (const path of fill) {
            for (const p of path.points) expect(p.x).toBeLessThanOrEqual(20 + 1e-6);
        }
        // Hidden, it covers nothing.
        const uncovered = polylines(dxfOf([box, { ...over, hidden: true }])).filter((p) => p.layer === CARD_ART_LAYERS.areaFill);
        expect(Math.max(...uncovered.flatMap((path) => path.points.map((p) => p.x)))).toBeCloseTo(30);
    });

    it("leaves out the outline when the area does not draw one", () => {
        const paths = polylines(dxfOf([{ ...box, outline: false }]));
        expect(paths.some((p) => p.layer === CARD_ART_LAYERS.areaOutline)).toBe(false);
    });

    it("leaves out hidden shapes", () => {
        expect(polylines(dxfOf([{ ...line, hidden: true }]))).toHaveLength(0);
    });

    it("closes a looped line", () => {
        const [path] = polylines(dxfOf([{ ...line, closed: true }]));
        expect(path.closed).toBe(true);
    });

    it("adds the card outline only when asked, on its own layer", () => {
        expect(dxfOf([], false)).not.toContain(CARD_ART_LAYERS.card);
        const withOutline = dxfOf([], true);
        expect(withOutline).toContain(CARD_ART_LAYERS.card);
        // Rounded corners come out as arcs.
        expect(withOutline.match(/\nARC\n/g)).toHaveLength(4);
    });

    it("draws areas before lines, as the canvas does", () => {
        const layers = polylines(dxfOf([line, box])).map((p) => p.layer);
        expect(layers[layers.length - 1]).toBe(CARD_ART_LAYERS.line);
        expect(layers[0]).toBe(CARD_ART_LAYERS.areaFill);
    });

    it("writes curves as fine polylines through the points, and straight runs as just their ends", () => {
        const rounded: AreaShape = {
            ...box,
            fill: { type: "none", params: {} },
            rings: [box.rings[0].map((v, i) => (i === 2 ? { ...v, handleIn: { x: 0, y: -4 }, handleOut: { x: -6, y: 0 }, smooth: true } : v))],
        };
        const [outline] = polylines(dxfOf([rounded]));
        expect(outline.points.length).toBeGreaterThan(10);
        expect(outline.points).toContainEqual({ x: 30, y: 68 });
        // The edge between the two top corners stays one straight segment.
        expect(outline.points.slice(0, 2)).toEqual([{ x: 10, y: 78 }, { x: 30, y: 78 }]);
    });
});

describe("dxfParts", () => {
    const cyan = { ...box, colour: AREA_COLOURS[0] };
    const orange = { ...box, id: "o", colour: AREA_COLOURS[1], rings: [[{ x: 10, y: 40 }, { x: 30, y: 40 }, { x: 30, y: 50 }]] };

    it("gives each colour of area a file, and the lines one of their own", () => {
        const parts = dxfParts([line, cyan, orange, { ...cyan, id: "c2" }, { ...line, id: "l2" }]);
        expect(parts.map((part) => [part.name, part.ids])).toEqual([
            ["cyan", ["a", "c2"]],
            ["orange", ["o"]],
            ["lines", ["l", "l2"]],
        ]);
        expect(dxfFileName("Tower", parts[0])).toBe("Tower - cyan.dxf");
        expect(dxfFileName("Tower", parts[2])).toBe("Tower - lines.dxf");
    });

    it("makes no file for shapes that draw nothing", () => {
        expect(dxfParts([{ ...line, hidden: true }, { ...cyan, fill: { type: "none", params: {} }, outline: false }])).toEqual([]);
        // An outline alone is something to draw.
        expect(dxfParts([{ ...cyan, fill: { type: "none", params: {} } }])).toHaveLength(1);
    });

    it("draws only its own shapes in each file, each with the card outline to line them up", () => {
        const shapes = [cyan, orange, line];
        const files = dxfParts(shapes).map((part) => generateCardArtDxf({ ...CARD, shapes, only: part.ids, includeCardOutline: true }));
        const [cyanFile, orangeFile, linesFile] = files.map((file) => polylines(file).filter((p) => p.layer !== CARD_ART_LAYERS.card));

        expect(cyanFile.some((p) => p.points.some((q) => q.y < 60))).toBe(false);
        expect(orangeFile.every((p) => p.points.every((q) => q.y <= 48 + 1e-6))).toBe(true);
        expect(linesFile.map((p) => p.layer)).toEqual([CARD_ART_LAYERS.line]);
        for (const file of files) expect(file).toContain(CARD_ART_LAYERS.card);
    });

    it("leaves a gap in a file's fill where an area in another file sits on top", () => {
        const over: AreaShape = {
            ...box,
            id: "b",
            colour: AREA_COLOURS[1],
            rings: [[{ x: 20, y: 5 }, { x: 40, y: 5 }, { x: 40, y: 25 }, { x: 20, y: 25 }]],
        };
        const shapes = [cyan, over];
        const [under] = dxfParts(shapes);
        const fill = polylines(generateCardArtDxf({ ...CARD, shapes, only: under.ids, includeCardOutline: false }))
            .filter((p) => p.layer === CARD_ART_LAYERS.areaFill);
        expect(fill.length).toBeGreaterThan(0);
        for (const path of fill) {
            for (const p of path.points) expect(p.x).toBeLessThanOrEqual(20 + 1e-6);
        }
    });
});

