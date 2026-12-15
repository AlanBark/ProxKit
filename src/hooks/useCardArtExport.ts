import { useCallback, useState } from "react";
import { useAppSettingsStore } from "../stores/appSettingsStore";
import { useCardArtStore } from "../stores/cardArtStore";
import { CARD_DIMENSIONS } from "../types/card";
import { saveBase64File, saveTextFile } from "../utils/library";
import { toDisplayUrl } from "../utils/imageSource";
import { dirname, joinPath } from "../utils/paths";
import { generateCardArtDxf } from "../utils/cardArt/dxf";
import { renderAdjustedImage } from "../utils/cardArt/renderImage";

/** Characters a Windows file name cannot contain. */
const ILLEGAL = /[/\\:*?"<>|]/g;

export type ExportKind = "dxf" | "image";

interface DialogFilter {
    name: string;
    extensions: string[];
}

function fileBase(name: string): string {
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
 * Saves card art's two outputs through the native save dialog: the DXF sketch
 * for the pen, and the card image with the areas' adjustments for the printer.
 */
export function useCardArtExport() {
    const [busy, setBusy] = useState<ExportKind | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [savedPath, setSavedPath] = useState<string | null>(null);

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
        setSavedPath(null);

        const { shapes, includeCardOutline } = useCardArtStore.getState();
        const contents = generateCardArtDxf({
            shapes,
            includeCardOutline,
            cardWidth: CARD_DIMENSIONS.width,
            cardHeight: CARD_DIMENSIONS.height,
        });

        try {
            const path = await choosePath("Save Sketch File", `${fileBase(baseName)}.dxf`, [
                { name: "DXF", extensions: ["dxf"] },
            ]);
            if (!path) return;

            setBusy("dxf");
            await saveTextFile(path, contents);
            setLastOutputDir(dirname(path));
            setSavedPath(path);
        } catch (caught) {
            setError(describe(caught, "Could not save the sketch file"));
        } finally {
            setBusy(null);
        }
    }, [choosePath, setLastOutputDir]);

    const exportImage = useCallback(async (baseName: string) => {
        setError(null);
        setSavedPath(null);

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
            setSavedPath(path);
        } catch (caught) {
            setError(describe(caught, "Could not save the image"));
        } finally {
            setBusy(null);
        }
    }, [choosePath, setLastOutputDir]);

    return { exportDxf, exportImage, busy, error, savedPath };
}
