import type { ImageSource } from "../../types/card";
import { pathSource } from "../imageSource";
import { driveIdFromPath } from "./images";

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/**
 * Asks for one card image with the native dialog. Desktop only.
 *
 * Anything named like a library file keeps its Drive id, whichever folder it
 * was picked from, so the project can fetch it again if the file goes.
 */
export async function pickCardImage(options: {
    title: string;
    defaultPath?: string;
}): Promise<ImageSource | null> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
        multiple: false,
        title: options.title,
        defaultPath: options.defaultPath,
        filters: [{ name: "Images", extensions: IMAGE_EXTENSIONS }],
    });
    if (typeof selected !== "string") return null;
    return pathSource(selected, driveIdFromPath(selected));
}
