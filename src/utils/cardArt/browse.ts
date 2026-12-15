import { listFiles, pathExists, readTextFile } from "../library";
import { CARD_ART_EXTENSION, parseCardArt } from "./format";

/** What a card art tile needs to show, without opening the project properly. */
export interface CardArtSummary {
    path: string;
    /** File name without the extension - what the user called it. */
    name: string;
    modifiedMs: number;
    areaCount: number;
    lineCount: number;
    /** The card image, used as the tile's cover. Absent if it cannot be shown. */
    coverPath?: string;
    /** Set when the file could not be read, so the tile can say so. */
    error?: string;
}

function stripExtension(fileName: string): string {
    const dot = fileName.lastIndexOf(".");
    return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/**
 * Reads enough of a project to describe it on a tile. A file that cannot be
 * read still gets a tile, carrying the reason, so it can be seen and removed.
 */
async function summarize(path: string, fileName: string, modifiedMs: number): Promise<CardArtSummary> {
    const base: CardArtSummary = {
        path,
        name: stripExtension(fileName),
        modifiedMs,
        areaCount: 0,
        lineCount: 0,
    };

    try {
        const file = parseCardArt(await readTextFile(path));
        const coverPath = file.image && (await pathExists(file.image.path)) ? file.image.path : undefined;
        return {
            ...base,
            areaCount: file.shapes.filter((shape) => shape.kind === "area").length,
            lineCount: file.shapes.filter((shape) => shape.kind === "line").length,
            ...(coverPath ? { coverPath } : {}),
        };
    } catch (error) {
        return {
            ...base,
            error: error instanceof Error ? error.message : "Could not read this card art",
        };
    }
}

/** Every card art project in the folder, newest first. */
export async function listCardArtProjects(folder: string): Promise<CardArtSummary[]> {
    const files = await listFiles(folder, CARD_ART_EXTENSION);
    return Promise.all(files.map((f) => summarize(f.path, f.fileName, f.modifiedMs)));
}
