import { useCallback, useState } from "react";
import { join } from "@tauri-apps/api/path";
import { useAppSettingsStore } from "../stores/appSettingsStore";
import { useCardArtStore } from "../stores/cardArtStore";
import { pathExists, readTextFile, saveTextFile } from "../utils/library";
import { dirname } from "../utils/paths";
import { resolveProjectsFolder } from "../utils/project/browse";
import { resolveImageRef } from "../utils/project/resolve";
import {
    CARD_ART_EXTENSION,
    hasUnsaveableImage,
    parseCardArt,
    serializeCardArt,
} from "../utils/cardArt/format";

function describe(error: unknown, fallback: string): string {
    if (typeof error === "string") return error;
    if (error instanceof Error) return error.message;
    return fallback;
}

/**
 * Creating, naming and opening `.cardart` projects.
 *
 * Mirrors useProjectFile: a new project has no file until it is named, and
 * from then on useCardArtAutosave keeps it current. Card art projects live in
 * the same projects folder as print-and-cut ones.
 */
export function useCardArtProject() {
    const [isBusy, setIsBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const projectsFolder = useAppSettingsStore((state) => state.projectsFolder);
    const libraryFolder = useAppSettingsStore((state) => state.libraryFolder);
    const setLastProjectDir = useAppSettingsStore((state) => state.setLastProjectDir);

    /** Starts empty. Nothing is written until the project is named. */
    const startNew = useCallback(() => {
        setError(null);
        useCardArtStore.getState().reset();
    }, []);

    /**
     * Writes the current card art to a newly named file and binds autosave to
     * it. Returns an error message, or null once saved.
     */
    const saveAs = useCallback(async (name: string): Promise<string | null> => {
        setError(null);
        setIsBusy(true);
        try {
            const folder = await resolveProjectsFolder(projectsFolder);
            const path = await join(folder, `${name}.${CARD_ART_EXTENSION}`);

            // Never write over an existing project; see useProjectFile.
            if (await pathExists(path)) {
                return `Card art called "${name}" already exists.`;
            }

            const state = useCardArtStore.getState();
            if (hasUnsaveableImage(state)) {
                return "The card image only exists in memory and cannot be saved. Open it from disk instead.";
            }

            await saveTextFile(path, JSON.stringify(serializeCardArt(state), null, 2));
            useCardArtStore.getState().setProjectPath(path);
            setLastProjectDir(dirname(path));
            return null;
        } catch (caught) {
            return describe(caught, "Could not save the card art");
        } finally {
            setIsBusy(false);
        }
    }, [projectsFolder, setLastProjectDir]);

    /**
     * Loads card art from a file.
     *
     * An image that cannot be found does not stop the project opening - the
     * shapes are the work - and its reference is kept so autosave does not
     * erase it before it is relinked.
     */
    const openFromPath = useCallback(async (path: string): Promise<boolean> => {
        if (isBusy) return false;
        setError(null);
        setIsBusy(true);
        try {
            const file = parseCardArt(await readTextFile(path));
            const image = await resolveImageRef(file.image, libraryFolder);

            useCardArtStore.getState().load(path, {
                image,
                missingImage: image ? null : file.image,
                bleed: file.bleed,
                includeCardOutline: file.includeCardOutline,
                shapes: file.shapes,
            });
            setLastProjectDir(dirname(path));
            return true;
        } catch (caught) {
            setError(describe(caught, "Could not open the card art"));
            return false;
        } finally {
            setIsBusy(false);
        }
    }, [isBusy, libraryFolder, setLastProjectDir]);

    return { startNew, saveAs, openFromPath, isBusy, error };
}
