// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FoundText } from "../types/generated/FoundText";
import type { TracedText } from "../types/generated/TracedText";
import { useTextReviewStore } from "./textReviewStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const review = () => useTextReviewStore.getState();

/** Three words across the middle of a 690 x 940 image of a card with 3mm bleed. */
const FOUND: FoundText = {
    width: 690,
    height: 940,
    words: [100, 250, 400].map((left, line) => ({
        corners: [
            { x: left, y: 400 },
            { x: left + 100, y: 400 },
            { x: left + 100, y: 430 },
            { x: left, y: 430 },
        ],
        line,
    })),
};

const TRACED: TracedText = { width: 690, height: 940, words: [[], []] };

/** A promise and the means to settle it, for results that arrive later. */
function later<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

async function startReviewing() {
    invoke.mockResolvedValueOnce(FOUND);
    await review().start("C:/cards/card.png", 3);
}

describe("textReviewStore", () => {
    beforeEach(() => {
        invoke.mockReset();
        review().cancel();
    });

    it("finds the words on the image and lists them for review", async () => {
        const found = later<FoundText>();
        invoke.mockReturnValueOnce(found.promise);
        const starting = review().start("C:/cards/card.png", 3);

        expect(review().status).toBe("finding");
        expect(invoke).toHaveBeenCalledWith("find_card_text", { path: "C:/cards/card.png" });
        found.resolve(FOUND);
        await starting;

        expect(review().status).toBe("reviewing");
        expect(review().size).toEqual({ width: 690, height: 940 });
        expect(review().words).toHaveLength(3);
    });

    it("drops a result that comes back after the review was cancelled", async () => {
        const found = later<FoundText>();
        invoke.mockReturnValueOnce(found.promise);
        const starting = review().start("C:/cards/card.png", 3);
        review().cancel();
        found.resolve(FOUND);
        await starting;

        expect(review().status).toBeNull();
        expect(review().words).toEqual([]);
    });

    it("says why when the words cannot be found", async () => {
        invoke.mockRejectedValueOnce("Could not open card.png: not found");
        await review().start("C:/cards/card.png", 3);
        expect(review().status).toBe("failed");
        expect(review().error).toBe("Could not open card.png: not found");
    });

    it("selects, toggles, deletes and undoes", async () => {
        await startReviewing();
        const [first, second, third] = review().words.map((word) => word.id);

        review().select([first]);
        review().select([second], "toggle");
        expect(review().selected).toEqual([first, second]);
        review().select([first], "toggle");
        expect(review().selected).toEqual([second]);
        review().select([third], "add");
        expect(review().selected).toEqual([second, third]);

        review().deleteSelected();
        expect(review().words.map((word) => word.id)).toEqual([first]);
        expect(review().selected).toEqual([]);

        review().undo();
        expect(review().words).toHaveLength(3);
        review().redo();
        expect(review().words).toHaveLength(1);

        review().selectAll();
        expect(review().selected).toEqual([first]);
    });

    it("traces the words left and ends the review", async () => {
        await startReviewing();
        review().select([review().words[1].id]);
        review().deleteSelected();
        invoke.mockResolvedValueOnce(TRACED);

        review().setPenWidth(0.5);
        review().setDeviation(0.1);
        const traced = await review().trace(3);

        expect(traced).toBe(TRACED);
        // 0.5 mm and 0.1 mm on a 690 pixel wide image of a card 63 + 2 x 3 mm across.
        expect(invoke).toHaveBeenLastCalledWith("trace_card_text", {
            path: "C:/cards/card.png",
            words: [FOUND.words[0].corners, FOUND.words[2].corners],
            penWidth: 5,
            deviation: 1,
        });
        expect(review().status).toBeNull();
    });

    it("keeps the pen width within reason and for next time", () => {
        review().setPenWidth(0.35);
        expect(review().penWidth).toBe(0.35);
        expect(localStorage.getItem("proxkit.cardArt.penWidth")).toBe("0.35");
        review().setPenWidth(50);
        expect(review().penWidth).toBe(2);
        review().cancel();
        expect(review().penWidth).toBe(2);
    });

    it("keeps the deviation within reason and for next time", () => {
        review().setDeviation(0.08);
        expect(review().deviation).toBe(0.08);
        expect(localStorage.getItem("proxkit.cardArt.deviation")).toBe("0.08");
        review().setDeviation(0);
        expect(review().deviation).toBe(0.005);
    });

    it("keeps the review going if tracing fails or the image has changed", async () => {
        await startReviewing();
        invoke.mockRejectedValueOnce("Could not read card.png as an image");
        expect(await review().trace(3)).toBeNull();
        expect(review().status).toBe("reviewing");
        expect(review().error).toBe("Could not read card.png as an image");

        invoke.mockResolvedValueOnce({ ...TRACED, width: 1380 });
        expect(await review().trace(3)).toBeNull();
        expect(review().status).toBe("reviewing");
        expect(review().words).toHaveLength(3);
    });
});
