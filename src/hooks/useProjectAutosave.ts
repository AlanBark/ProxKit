import { useEffect, useRef, useState } from "react";
import { useCardStore } from "../stores/cardStore";
import { useProjectSettingsStore } from "../stores/projectSettingsStore";
import { saveTextFile } from "../utils/library";
import { serializeProject, unsaveableCards, type SerializeInput } from "../utils/project/format";
import { currentSettings } from "./useProjectFile";

/** How long editing has to pause before a write. */
const DEBOUNCE_MS = 800;

export type SaveState =
    | { kind: "idle" }
    | { kind: "saving" }
    | { kind: "saved"; at: number }
    | { kind: "error"; message: string };

interface PendingWrite {
    path: string;
    json: string;
    key: string;
}

/** The project's content without its timestamp, for telling real changes from none. */
function contentKey(input: SerializeInput): string {
    return JSON.stringify(serializeProject(input, ""));
}

/**
 * Writes the open project back to its file as it changes.
 *
 * There is no save button, so this is the only thing standing between a user's
 * work and losing it. These rules keep that honest:
 *
 * - it never writes before the project it is watching has finished loading,
 *   which would overwrite a project with the empty state that precedes it;
 * - it refuses to write a card list containing in-memory images, which would
 *   produce a file that silently will not reopen;
 * - it reports "saving" the instant something changes, not when the write
 *   starts, so the indicator never claims work is safe while it is still
 *   sitting in the debounce window;
 * - it compares content without the save timestamp, so churn that changes
 *   nothing saved - thumbnails arriving, mostly - writes nothing. Comparing
 *   with the timestamp made every change look new, so merely opening a
 *   project rewrote it and moved it to the front of the shelf;
 * - a write still waiting out the debounce when the editor closes is made
 *   anyway, so leaving straight after an edit does not lose it.
 */
export function useProjectAutosave(): SaveState {
    const [state, setState] = useState<SaveState>({ kind: "idle" });

    const projectPath = useCardStore((s) => s.projectPath);
    const cardMap = useCardStore((s) => s.cardMap);
    const cardOrder = useCardStore((s) => s.cardOrder);
    const settings = useProjectSettingsStore();

    // The project whose contents are currently in the stores. Until this agrees
    // with projectPath, what we hold belongs to a different project (or to no
    // project) and must not be written anywhere.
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

        const input: SerializeInput = {
            settings: currentSettings(settings),
            defaultCardBack: settings.defaultCardBack,
            cardMap,
            cardOrder,
        };

        const unsaveable = unsaveableCards(input);
        if (unsaveable.length > 0) {
            pending.current = null;
            setState({
                kind: "error",
                message:
                    `Not saved - ${unsaveable.length} card` +
                    `${unsaveable.length === 1 ? "" : "s"} only exist in memory`,
            });
            return;
        }

        const key = contentKey(input);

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

        // Say so immediately: the work is not on disk yet.
        setState({ kind: "saving" });
        pending.current = { path: projectPath, key, json: JSON.stringify(serializeProject(input), null, 2) };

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
                        message: error instanceof Error ? error.message : "Could not save",
                    });
                }
            }
        }, DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [projectPath, cardMap, cardOrder, settings]);

    // Flush on the way out. The debounce effect's own cleanup has already
    // cancelled the timer, but leaves the write it was holding.
    useEffect(() => () => {
        const write = pending.current;
        if (!write) return;
        pending.current = null;
        saveTextFile(write.path, write.json).catch((error) => {
            console.error("Could not save the project on leaving:", error);
        });
    }, []);

    return state;
}
