import { CARD_DIMENSIONS, type ImageSource } from "../../types/card";
import { toImageRef, type ProjectImageRef } from "../project/format";
import { handlesFromCurvePoints, isClosed, shapeRings, withRings } from "./geometry";
import { MIN_AREA_POINTS, MIN_LINE_POINTS, type Shape, type Vertex } from "./types";

export const CARD_ART_FORMAT = "proxkit-card-art";
/**
 * 2: points carry Bezier handles, as a pen tool's do. Version 1 files bent
 * their paths through curve points by a rule instead; they are read by
 * working out the handles that rule gave.
 */
export const CARD_ART_VERSION = 2;
/**
 * Its own extension rather than `.proxkit`, so card art sits in the same
 * projects folder without builds that predate it listing it as unreadable.
 */
export const CARD_ART_EXTENSION = "cardart";

/**
 * A saved card art project.
 *
 * Like a print-and-cut project it names its image rather than containing it,
 * with the Drive id kept so a moved or deleted MPCFill image can be fetched
 * again. Shapes are stored as they are held in memory.
 */
export interface CardArtFile {
    format: typeof CARD_ART_FORMAT;
    version: number;
    savedAt: string;
    /** The trimmed card size in mm that every coordinate is measured on. */
    card: { width: number; height: number };
    image: ProjectImageRef | null;
    /** Bleed in mm around the card in the image. */
    bleed: number;
    includeCardOutline: boolean;
    shapes: Shape[];
}

/** What a project holds, as the editor has it. */
export interface CardArtContent {
    image: ImageSource | null;
    /**
     * The image a project names but which could not be found when it was
     * opened. Kept so that saving the project does not forget it, and written
     * back until a new image is chosen.
     */
    missingImage: ProjectImageRef | null;
    bleed: number;
    includeCardOutline: boolean;
    shapes: Shape[];
}

/** Builds the object written to disk. Pure - no filesystem access. */
export function serializeCardArt(
    content: CardArtContent,
    savedAt: string = new Date().toISOString()
): CardArtFile {
    return {
        format: CARD_ART_FORMAT,
        version: CARD_ART_VERSION,
        savedAt,
        card: { width: CARD_DIMENSIONS.width, height: CARD_DIMENSIONS.height },
        image: content.image ? toImageRef(content.image) : content.missingImage,
        bleed: content.bleed,
        includeCardOutline: content.includeCardOutline,
        shapes: content.shapes,
    };
}

/** True when the image only exists in memory and a file could not name it. */
export function hasUnsaveableImage(content: CardArtContent): boolean {
    return !!content.image && content.image.kind !== "path";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function isOptionalBoolean(value: unknown): boolean {
    return value === undefined || typeof value === "boolean";
}

function isPoint(value: unknown): boolean {
    return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isPointList(value: unknown, minimum: number): boolean {
    return Array.isArray(value)
        && value.length >= minimum
        && value.every((p) => isPoint(p)
            && isOptionalBoolean(p.smooth)
            && (p.handleIn === undefined || isPoint(p.handleIn))
            && (p.handleOut === undefined || isPoint(p.handleOut)));
}

function isNumberRecord(value: unknown): boolean {
    return isRecord(value) && Object.values(value).every(isFiniteNumber);
}

function damaged(what: string): Error {
    return new Error(`That card art file is damaged: ${what} could not be read.`);
}

function checkImageRef(value: unknown): void {
    if (value === null) return;
    if (
        !isRecord(value)
        || typeof value.path !== "string"
        || typeof value.fileName !== "string"
        || (value.driveId !== undefined && typeof value.driveId !== "string")
    ) {
        throw damaged("its card image");
    }
}

function checkShape(value: unknown, index: number): void {
    const where = `shape ${index + 1}`;
    if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.name !== "string") {
        throw damaged(where);
    }
    if (!isOptionalBoolean(value.hidden) || !isOptionalBoolean(value.smooth)) {
        throw damaged(where);
    }
    if (value.group !== undefined && typeof value.group !== "string") throw damaged(where);

    if (value.kind === "area") {
        if (!Array.isArray(value.rings) || value.rings.length === 0) throw damaged(where);
        if (!value.rings.every((ring) => isPointList(ring, MIN_AREA_POINTS))) throw damaged(where);
        const fill = value.fill;
        if (!isRecord(fill) || typeof fill.type !== "string" || !isNumberRecord(fill.params)) {
            throw damaged(`the fill of ${where}`);
        }
        if (typeof value.outline !== "boolean") throw damaged(where);
        if (value.colour !== undefined && typeof value.colour !== "string") throw damaged(where);
        if (value.inset !== undefined && !(typeof value.inset === "number" && value.inset >= 0)) throw damaged(where);
        if (value.adjust !== undefined && !isNumberRecord(value.adjust)) {
            throw damaged(`the image settings of ${where}`);
        }
        return;
    }

    if (value.kind === "line") {
        if (!isPointList(value.points, MIN_LINE_POINTS)) throw damaged(where);
        if (typeof value.closed !== "boolean") throw damaged(where);
        return;
    }

    throw damaged(where);
}

/**
 * Brings a shape from a version 1 file up to date.
 *
 * The very first files marked a whole shape smooth, and later ones each
 * point; either way a curve point bent the path through it as a Catmull-Rom
 * curve, which is a Bezier curve with handles worked out from its
 * neighbours. Those handles are worked out here, so it is drawn just as it was.
 */
function upgradeShape(shape: Shape & { smooth?: boolean }): Shape {
    const { smooth, ...rest } = shape;
    const closed = isClosed(rest);
    return withRings(rest, shapeRings(rest).map((ring) => {
        const marked: Vertex[] = smooth === undefined ? ring : ring.map((v) => (smooth ? { ...v, smooth: true } : v));
        return handlesFromCurvePoints(marked, closed);
    }));
}

/**
 * Reads a card art file, rejecting anything this build cannot understand.
 *
 * Strict for the same reason project files are: autosave writes back whatever
 * was read, so a half-understood file would quietly lose the parts it skipped.
 * Fill types and image settings this build does not know are the exception -
 * they are kept as they are and simply do nothing here.
 */
export function parseCardArt(json: string): CardArtFile {
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch {
        throw new Error("That file is not valid card art - it is not readable JSON.");
    }

    if (!isRecord(parsed) || parsed.format !== CARD_ART_FORMAT) {
        throw new Error("That file is not a ProxKit card art project.");
    }
    if (!isFiniteNumber(parsed.version)) {
        throw new Error("That card art file has no version and cannot be read.");
    }
    if (parsed.version > CARD_ART_VERSION) {
        throw new Error(
            `That card art was saved by a newer version of ProxKit (format ${parsed.version}, ` +
            `this build reads ${CARD_ART_VERSION}). Update to open it.`
        );
    }

    const card = parsed.card;
    if (!isRecord(card) || !isFiniteNumber(card.width) || !isFiniteNumber(card.height)) {
        throw damaged("its card size");
    }
    checkImageRef(parsed.image);
    if (!isFiniteNumber(parsed.bleed) || parsed.bleed < 0) throw damaged("its image bleed");
    if (typeof parsed.includeCardOutline !== "boolean") throw damaged("its settings");
    if (!Array.isArray(parsed.shapes)) throw damaged("its shapes");

    parsed.shapes.forEach(checkShape);
    const shapes = parsed.version < 2 ? (parsed.shapes as Shape[]).map(upgradeShape) : (parsed.shapes as Shape[]);
    if (new Set(shapes.map((shape) => shape.id)).size !== shapes.length) throw damaged("its shapes");

    return { ...parsed, shapes } as unknown as CardArtFile;
}
