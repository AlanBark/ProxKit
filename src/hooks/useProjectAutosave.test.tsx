// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useProjectAutosave } from "./useProjectAutosave";
import { useCardStore } from "../stores/cardStore";
import type { CardImage } from "../types/card";

const { saveTextFile } = vi.hoisted(() => ({
    saveTextFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
}));

vi.mock("../utils/library", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../utils/library")>()),
    saveTextFile,
}));

const PATH = "C:/projects/Test.proxkit";

const card: CardImage = {
    id: "a",
    name: "Black Lotus",
    image: { kind: "path", path: "C:/lib/Black Lotus (1a).png", driveId: "1a" },
    bleed: 3,
    useCustomBleed: false,
    cardBackBleed: 3,
    useCustomCardBackBleed: false,
};

const cards = () => useCardStore.getState();

function updateCard(change: Partial<CardImage>) {
    act(() => {
        cards().setCardMap((map) => new Map(map).set("a", { ...map.get("a")!, ...change }));
    });
}

async function waitOutTheDebounce() {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
    });
}

describe("useProjectAutosave", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        saveTextFile.mockReset();
        saveTextFile.mockResolvedValue(undefined);
        act(() => {
            cards().setCardMap(new Map([["a", card]]));
            cards().setCardOrder(["a"]);
            cards().setProjectPath(PATH);
        });
    });

    afterEach(() => {
        cleanup();
        act(() => cards().setProjectPath(null));
        vi.useRealTimers();
    });

    it("does not rewrite the project when nothing saved has changed", async () => {
        const { result } = renderHook(() => useProjectAutosave());
        await waitOutTheDebounce();

        // A thumbnail arriving changes the card in memory, not the file.
        updateCard({ thumbnail: { kind: "path", path: "C:/lib/thumbnails/a.jpg" }, thumbnailKey: "k" });
        await waitOutTheDebounce();

        expect(saveTextFile).not.toHaveBeenCalled();
        expect(result.current.kind).toBe("idle");
    });

    it("writes a real change once, after the pause", async () => {
        const { result } = renderHook(() => useProjectAutosave());
        updateCard({ name: "Mox Pearl" });
        expect(result.current.kind).toBe("saving");

        await waitOutTheDebounce();

        expect(saveTextFile).toHaveBeenCalledTimes(1);
        const [path, json] = saveTextFile.mock.calls[0];
        expect(path).toBe(PATH);
        expect(JSON.parse(json).cards.a.name).toBe("Mox Pearl");
        expect(result.current.kind).toBe("saved");

        // The same content again is not a change.
        updateCard({ thumbnailKey: "other" });
        await waitOutTheDebounce();
        expect(saveTextFile).toHaveBeenCalledTimes(1);
    });

    it("still writes an edit made just before the editor closes", () => {
        const { unmount } = renderHook(() => useProjectAutosave());
        updateCard({ name: "Mox Pearl" });
        unmount();

        expect(saveTextFile).toHaveBeenCalledTimes(1);
        expect(JSON.parse(saveTextFile.mock.calls[0][1]).cards.a.name).toBe("Mox Pearl");
    });
});
