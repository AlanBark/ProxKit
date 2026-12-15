import { describe, expect, it } from "vitest";
import { cardNameFromPath, driveIdFromPath, orderImages, parseDriveReference } from "./images";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("driveIdFromPath", () => {
    it("reads the id from an MPC Autofill style name", () => {
        expect(driveIdFromPath(`C:\\Cards\\Black Lotus (${ID}).png`)).toBe(ID);
        expect(driveIdFromPath(`/cards/Black Lotus.png (${ID}).jpg`)).toBe(ID);
    });

    it("ignores short parenthesised text that cannot be an id", () => {
        expect(driveIdFromPath("C:/Cards/Island (1).png")).toBeUndefined();
        expect(driveIdFromPath("C:/Cards/Delver (back).png")).toBeUndefined();
        expect(driveIdFromPath("C:/Cards/scan.png")).toBeUndefined();
    });
});

describe("cardNameFromPath", () => {
    it("drops the id and extensions", () => {
        expect(cardNameFromPath(`C:\\Cards\\Black Lotus (${ID}).png`)).toBe("Black Lotus");
        expect(cardNameFromPath(`C:/Cards/Black Lotus.png (${ID}).jpg`)).toBe("Black Lotus");
        expect(cardNameFromPath("C:/Cards/St. Elsewhere.webp")).toBe("St. Elsewhere");
        expect(cardNameFromPath(`C:/Cards/Delver (back) (${ID}).jpg`)).toBe("Delver (back)");
    });
});

describe("parseDriveReference", () => {
    it("accepts a bare id or the usual Drive links", () => {
        expect(parseDriveReference(`  ${ID} `)).toBe(ID);
        expect(parseDriveReference(`https://drive.google.com/file/d/${ID}/view?usp=sharing`)).toBe(ID);
        expect(parseDriveReference(`https://drive.google.com/open?id=${ID}`)).toBe(ID);
        expect(parseDriveReference(`https://drive.google.com/uc?export=download&id=${ID}`)).toBe(ID);
    });

    it("rejects anything else", () => {
        expect(parseDriveReference("")).toBeNull();
        expect(parseDriveReference("Black Lotus")).toBeNull();
        expect(parseDriveReference("https://example.com/")).toBeNull();
    });
});

describe("orderImages", () => {
    it("lists each image once: fronts, then backs, then the shared back", () => {
        const images = orderImages({
            cards: [
                { id: "front-a", name: "Delver.png", backId: "back-a" },
                { id: "front-b", name: "Island.png" },
                { id: "front-a", name: "Delver.png", backId: "back-a" },
            ],
            cardback: "shared",
        });
        expect(images.map((i) => i.id)).toEqual(["front-a", "front-b", "back-a", "shared"]);
        expect(images[0]).toEqual({ id: "front-a", name: "Delver", label: "Delver" });
        expect(images[2].label).toBe("Delver - back");
    });
});
