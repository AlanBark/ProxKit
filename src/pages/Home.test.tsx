// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { HeroUIProvider } from "@heroui/react";
import { DesktopHome } from "./Home";
import type { ProjectSummary } from "../utils/project/browse";
import type { CardArtSummary } from "../utils/cardArt/browse";

const { listProjects, listCardArtProjects, deleteFile, ask } = vi.hoisted(() => ({
    listProjects: vi.fn<() => Promise<ProjectSummary[]>>(),
    listCardArtProjects: vi.fn<() => Promise<CardArtSummary[]>>(),
    deleteFile: vi.fn<(path: string) => Promise<void>>(),
    ask: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("../utils/project/browse", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../utils/project/browse")>()),
    resolveProjectsFolder: async () => "C:/projects",
    listProjects,
}));
vi.mock("../utils/cardArt/browse", () => ({ listCardArtProjects }));
vi.mock("../utils/library", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../utils/library")>()),
    deleteFile,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask, open: vi.fn(), save: vi.fn() }));

const NAMES = /^(Modern deck|Lotus foil|Old cube)$/;

function shownNames(): string[] {
    return screen.queryAllByText(NAMES).map((element) => element.textContent ?? "");
}

function filterButton(name: RegExp) {
    return within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name });
}

/** Without animations, which the test DOM cannot run. */
function renderShelf() {
    render(<HeroUIProvider disableAnimation><MemoryRouter><DesktopHome /></MemoryRouter></HeroUIProvider>);
}

async function renderHome() {
    renderShelf();
    await screen.findByText("Modern deck");
}

describe("the home screen", () => {
    beforeEach(() => {
        sessionStorage.clear();
        listProjects.mockResolvedValue([
            { path: "C:/projects/Modern deck.proxkit", name: "Modern deck", modifiedMs: 3000, cardCount: 60 },
            { path: "C:/projects/Old cube.proxkit", name: "Old cube", modifiedMs: 1000, cardCount: 1 },
        ]);
        listCardArtProjects.mockResolvedValue([
            { path: "C:/projects/Lotus foil.cardart", name: "Lotus foil", modifiedMs: 2000, areaCount: 3, lineCount: 2 },
        ]);
        deleteFile.mockReset();
        deleteFile.mockResolvedValue(undefined);
        ask.mockReset();
    });
    afterEach(cleanup);

    it("shows the tools above every project, newest first", async () => {
        await renderHome();
        expect(screen.getByText("New Print and Cut")).toBeTruthy();
        expect(screen.getByText("New Card Art")).toBeTruthy();
        expect(shownNames()).toEqual(["Modern deck", "Lotus foil", "Old cube"]);
        expect(screen.getByText(/3 areas · 2 lines/)).toBeTruthy();
    });

    it("narrows the shelf to one kind, and remembers it", async () => {
        await renderHome();
        fireEvent.click(filterButton(/^Card Art/));
        expect(shownNames()).toEqual(["Lotus foil"]);
        cleanup();

        // Back from an editor: still on card art.
        renderShelf();
        await screen.findByText("Lotus foil");
        expect(shownNames()).toEqual(["Lotus foil"]);
    });

    it("finds a project by name", async () => {
        await renderHome();
        const search = screen.getByLabelText("Search projects");
        fireEvent.change(search, { target: { value: "CUBE" } });
        expect(shownNames()).toEqual(["Old cube"]);
        fireEvent.change(search, { target: { value: "sliver" } });
        expect(screen.getByText('Nothing called "sliver".')).toBeTruthy();
    });

    it("asks before deleting a project", async () => {
        await renderHome();
        const deleteOldCube = async () => {
            fireEvent.click(screen.getByLabelText("Actions for Old cube"));
            fireEvent.click(await screen.findByText("Delete…"));
        };

        ask.mockResolvedValue(false);
        await deleteOldCube();
        await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
        expect(deleteFile).not.toHaveBeenCalled();

        ask.mockResolvedValue(true);
        await deleteOldCube();
        await waitFor(() => expect(deleteFile).toHaveBeenCalledWith("C:/projects/Old cube.proxkit"));
    });
});
