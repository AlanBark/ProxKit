import { useEffect, useRef, useState } from "react";
import { useCardArtStore } from "../stores/cardArtStore";
import { saveTextFile } from "../utils/library";
import { hasUnsaveableImage, serializeCardArt, type CardArtContent } from "../utils/cardArt/format";
import type { SaveState } from "./useProjectAutosave";

/** How long editing has to pause before a write. */
const DEBOUNCE_MS = 800;

interface PendingWrite {
    path: string;
    json: string;
    key: string;
}

/** The project's content without its timestamp, for telling real changes from none. */
function contentKey(content: CardArtContent): string {
    return JSON.stringify(serializeCardArt(content, ""));
}

/**
 * Writes the open card art back to its file as it changes.
 *
 * Follows useProjectAutosave's rules - never write before the project has
 * loaded, never write what would not reopen, say "saving" the moment there is
 * unsaved work - plus two of its own:
 *
 * - changes are compared without the save timestamp, so nothing is written
 *   when nothing has changed;
 * - a write still waiting out the debounce when the editor closes is made
 *   anyway, so leaving straight after an edit does not lose it.
 */
export function useCardArtAutosave(): SaveState {
    const [state, setState] = useState<SaveState>({ kind: "idle" });

    const projectPath = useCardArtStore((s) => s.projectPath);
    const image = useCardArtStore((s) => s.image);
    const missingImage = useCardArtStore((s) => s.missingImage);
    const bleed = useCardArtStore((s) => s.bleed);
    const includeCardOutline = useCardArtStore((s) => s.includeCardOutline);
    const shapes = useCardArtStore((s) => s.shapes);

    // The project whose contents are in the store; until it matches
    // projectPath, what is held belongs to something else.
    const boundTo = useRef<string | null>(null);
    // The content most recently written, or being written.
    const lastWritten = useRef<string | null>(null);
    const pending = useRef<PendingWrite | null>(null);

    useEffect(() => {
        if (!projectPath) {
            boundTo.current = null;
            lastWritten.current = null;
            pending.current = null;
            setState({ kind: "idle" });
            return;
        }

        const content: CardArtContent = { image, missingImage, bleed, includeCardOutline, shapes };
        if (hasUnsaveableImage(content)) {
            pending.current = null;
            setState({ kind: "error", message: "Not saved - the card image only exists in memory" });
            return;
        }

        const key = contentKey(content);

        // First run for this path is the load itself, not an edit.
        if (boundTo.current !== projectPath) {
            boundTo.current = projectPath;
            lastWritten.current = key;
            pending.current = null;
            setState({ kind: "idle" });
            return;
        }

        if (key === lastWritten.current) {
            // Back to what is on disk - an undo inside the debounce, say.
            pending.current = null;
            setState((current) => (current.kind === "saving" ? { kind: "saved", at: Date.now() } : current));
            return;
        }

        setState({ kind: "saving" });
        pending.current = { path: projectPath, key, json: JSON.stringify(serializeCardArt(content), null, 2) };

        let cancelled = false;
        const timer = setTimeout(async () => {
            const write = pending.current;
            if (!write) return;
            pending.current = null;
            // Recorded before the write finishes, so an edit made meanwhile is
            // compared against what is about to be on disk.
            lastWritten.current = write.key;
            try {
                await saveTextFile(write.path, write.json);
                if (!cancelled) setState({ kind: "saved", at: Date.now() });
            } catch (error) {
                // Nothing is known to be on disk now, so the next edit must write.
                lastWritten.current = null;
                if (!cancelled) {
                    setState({
                        kind: "error",
                        message: error instanceof Error ? error.message : String(error),
                    });
                }
            }
        }, DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [projectPath, image, missingImage, bleed, includeCardOutline, shapes]);

    // Flush on the way out. The debounce effect's own cleanup has already
    // cancelled the timer, but leaves the write it was holding.
    useEffect(() => () => {
        const write = pending.current;
        if (!write) return;
        pending.current = null;
        saveTextFile(write.path, write.json).catch((error) => {
            console.error("Could not save card art on leaving:", error);
        });
    }, []);

    return state;
}
