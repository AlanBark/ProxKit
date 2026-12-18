import { useCallback, useState } from "react";
import { useAppSettingsStore } from "../stores/appSettingsStore";
import { useCardArtStore } from "../stores/cardArtStore";
import { CARD_DIMENSIONS } from "../types/card";
import { pathExists, saveBase64File, saveTextFile } from "../utils/library";
import { toDisplayUrl } from "../utils/imageSource";
import { basename, dirname, joinPath } from "../utils/paths";
import { dxfFileName, dxfParts, generateCardArtDxf } from "../utils/cardArt/dxf";
import { renderAdjustedImage } from "../utils/cardArt/renderImage";

/** Characters a Windows file name cannot contain. */
const ILLEGAL = /[/\\:*?"<>|]/g;

export type ExportKind = "dxf" | "image";

/** What the last export wrote: the files' names, and the folder they are in. */
export interface SavedFiles {
    names: string[];
    folder: string;
}

interface DialogFilter {
    name: string;
    extensions: string[];
}

/** A name for exported files, with anything Windows would refuse taken out. */
export function fileBase(name: string): string {
    return name.replace(ILLEGAL, "_").trim() || "card-art";
}

function describe(caught: unknown, fallback: string): string {
    if (typeof caught === "string") return caught;
    if (caught instanceof Error) return caught.message;
    return fallback;
}

function samePath(a: string, b: string): boolean {
    const normalise = (path: string) => path.replace(/\\/g, "/").toLowerCase();
    return normalise(a) === normalise(b);
}

/**
 * Saves card art's two outputs: the DXF sketch for the pen - a file for each
 * job on the cutter, into a folder - and the card image with the areas'
 * adjustments for the printer, through the native save dialog.
 */
export function useCardArtExport() {
    const [busy, setBusy] = useState<ExportKind | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState<SavedFiles | null>(null);

    const lastOutputDir = useAppSettingsStore((state) => state.lastOutputDir);
    const setLastOutputDir = useAppSettingsStore((state) => state.setLastOutputDir);

    /** Where to save, or null if the dialog was cancelled. */
    const choosePath = useCallback(async (title: string, fileName: string, filters: DialogFilter[]) => {
        const { save } = await import("@tauri-apps/plugin-dialog");
        return save({
            title,
            defaultPath: lastOutputDir ? joinPath(lastOutputDir, fileName) : fileName,
            filters,
        });
    }, [lastOutputDir]);

    const exportDxf = useCallback(async (baseName: string) => {
        setError(null);
        setSaved(null);

        const { shapes, includeCardOutline } = useCardArtStore.getState();
        const parts = dxfParts(shapes);
        if (parts.length === 0) return;

        try {
            const { ask, open } = await import("@tauri-apps/plugin-dialog");
            const folder = await open({
                title: "Choose a folder for the DXF files",
                directory: true,
                multiple: false,
                defaultPath: lastOutputDir ?? undefined,
            });
            if (typeof folder !== "string") return;

            const base = fileBase(baseName);
            const files = parts.map((part) => ({ part, path: joinPath(folder, dxfFileName(base, part)) }));
            const existing: string[] = [];
            for (const { path } of files) {
                if (await pathExists(path)) existing.push(basename(path));
            }
            if (existing.length > 0) {
                const replace = await ask(`${existing.join(", ")} already ${existing.length === 1 ? "exists" : "exist"} in that folder. Replace ${existing.length === 1 ? "it" : "them"}?`, {
                    title: "Replace files",
                    kind: "warning",
                });
                if (!replace) return;
            }

            setBusy("dxf");
            for (const { part, path } of files) {
                await saveTextFile(path, generateCardArtDxf({
                    shapes,
                    only: part.ids,
                    includeCardOutline,
                    cardWidth: CARD_DIMENSIONS.width,
                    cardHeight: CARD_DIMENSIONS.height,
                }));
            }
            setLastOutputDir(folder);
            setSaved({ names: files.map(({ path }) => basename(path)), folder });
        } catch (caught) {
            setError(describe(caught, "Could not save the sketch files"));
        } finally {
            setBusy(null);
        }
    }, [lastOutputDir, setLastOutputDir]);

    const exportImage = useCallback(async (baseName: string) => {
        setError(null);
        setSaved(null);

        const { image, bleed, shapes } = useCardArtStore.getState();
        const url = toDisplayUrl(image);
        if (!image || !url) return;

        try {
            const path = await choosePath("Save Card Image", `${fileBase(baseName)}.png`, [
                { name: "PNG", extensions: ["png"] },
                { name: "JPEG", extensions: ["jpg", "jpeg"] },
            ]);
            if (!path) return;
            // The project traces over that file; replacing it with an adjusted
            // copy would adjust it again every time.
            if (image.kind === "path" && samePath(path, image.path)) {
                setError("That is the card's own image. Save the adjusted copy under another name so the original is kept.");
                return;
            }

            setBusy("image");
            const data = await renderAdjustedImage({
                url,
                crossOrigin: image.kind === "path",
                bleed,
                cardWidth: CARD_DIMENSIONS.width,
                cardHeight: CARD_DIMENSIONS.height,
                shapes,
                type: /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/png",
            });
            await saveBase64File(path, data);
            setLastOutputDir(dirname(path));
            setSaved({ names: [basename(path)], folder: dirname(path) ?? "" });
        } catch (caught) {
            setError(describe(caught, "Could not save the image"));
        } finally {
            setBusy(null);
        }
    }, [choosePath, setLastOutputDir]);

    return { exportDxf, exportImage, busy, error, saved };
}
