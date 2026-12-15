import { describe, expect, it } from "vitest";
import { filterShelf, shelfCounts, shelfItems } from "./shelf";
import type { ProjectSummary } from "./browse";
import type { CardArtSummary } from "../cardArt/browse";

const projects: ProjectSummary[] = [
    { path: "C:/p/Modern deck.proxkit", name: "Modern deck", modifiedMs: 3000, cardCount: 60 },
    { path: "C:/p/Old cube.proxkit", name: "Old cube", modifiedMs: 1000, cardCount: 1 },
    { path: "C:/p/Empty.proxkit", name: "Empty", modifiedMs: 500, cardCount: 0 },
];

const cardArt: CardArtSummary[] = [
    { path: "C:/p/Lotus foil.cardart", name: "Lotus foil", modifiedMs: 2000, areaCount: 3, lineCount: 1 },
    { path: "C:/p/Blank.cardart", name: "Blank", modifiedMs: 100, areaCount: 0, lineCount: 0 },
];

describe("the project shelf", () => {
    it("puts both kinds in one list, newest first", () => {
        const items = shelfItems(projects, cardArt);
        expect(items.map((item) => item.name)).toEqual(["Modern deck", "Lotus foil", "Old cube", "Empty", "Blank"]);
        expect(items.map((item) => item.kind)).toEqual(["print", "cardArt", "print", "print", "cardArt"]);
    });

    it("sums each project up in its own terms", () => {
        const summaries = Object.fromEntries(shelfItems(projects, cardArt).map((item) => [item.name, item.summary]));
        expect(summaries).toEqual({
            "Modern deck": "60 cards",
            "Old cube": "1 card",
            Empty: "No cards",
            "Lotus foil": "3 areas · 1 line",
            Blank: "Nothing traced",
        });
    });

    it("counts what each filter would show", () => {
        expect(shelfCounts(shelfItems(projects, cardArt))).toEqual({ all: 5, print: 3, cardArt: 2 });
    });

    it("filters by kind and searches names in any case", () => {
        const items = shelfItems(projects, cardArt);
        expect(filterShelf(items, "cardArt", "").map((item) => item.name)).toEqual(["Lotus foil", "Blank"]);
        expect(filterShelf(items, "all", "  CUBE ").map((item) => item.name)).toEqual(["Old cube"]);
        expect(filterShelf(items, "cardArt", "cube")).toEqual([]);
    });
});
