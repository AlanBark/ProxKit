import type { MPCFillOrder } from "../mpcfill/types";
import { basename } from "../paths";

/**
 * Naming and finding card images for card art.
 *
 * Library files follow MPC Autofill's convention, `Name (driveId).ext`, which
 * is what lets an image opened straight from disk keep its Drive id - and with
 * it, the project's ability to fetch the image again if the file goes.
 */

/** Google Drive file ids: long, URL-safe. Long enough not to match "(1)" or "(back)". */
const DRIVE_ID = "[A-Za-z0-9_-]{20,}";
const ID_TOKEN = new RegExp(`\\((${DRIVE_ID})\\)[^()]*$`);
const ID_TOKEN_AT_END = new RegExp(`\\s*\\(${DRIVE_ID}\\)$`);
const BARE_ID = new RegExp(`^${DRIVE_ID}$`);
const ID_IN_PATH = new RegExp(`/d/(${DRIVE_ID})`);
const ID_IN_QUERY = new RegExp(`[?&]id=(${DRIVE_ID})`);
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** The Drive id in an MPC Autofill style file name, if it has one. */
export function driveIdFromPath(path: string): string | undefined {
    return ID_TOKEN.exec(basename(path))?.[1];
}

/** A card name without the image extension MPCFill names usually carry. */
export function displayCardName(name: string): string {
    return name.trim().replace(IMAGE_EXTENSION, "").trim() || "Card";
}

/**
 * The card's name from its file name: "Black Lotus (1AbC…).png" is "Black
 * Lotus". Files named before this convention may carry the extension twice -
 * "Black Lotus.png (1AbC…).jpg" - so it is stripped on both sides of the id.
 */
export function cardNameFromPath(path: string): string {
    const withoutId = basename(path).replace(IMAGE_EXTENSION, "").replace(ID_TOKEN_AT_END, "");
    return displayCardName(withoutId);
}

/**
 * The Drive id in whatever was pasted: a bare id, a Drive file link
 * (`/file/d/<id>/view`) or anything carrying `id=<id>`. Null if there is none.
 */
export function parseDriveReference(text: string): string | null {
    const value = text.trim();
    if (BARE_ID.test(value)) return value;
    return ID_IN_PATH.exec(value)?.[1] ?? ID_IN_QUERY.exec(value)?.[1] ?? null;
}

/** One image in an MPCFill order that can be chosen as card art. */
export interface OrderImage {
    id: string;
    /** Passed to the library as the file's name. */
    name: string;
    /** Shown in the list. */
    label: string;
}

/**
 * Every distinct image in an order: fronts in order, then per-card backs, then
 * the shared card back. Copies of a card are one image, listed once.
 */
export function orderImages(order: MPCFillOrder): OrderImage[] {
    const seen = new Set<string>();
    const images: OrderImage[] = [];
    const add = (image: OrderImage) => {
        if (seen.has(image.id)) return;
        seen.add(image.id);
        images.push(image);
    };

    for (const card of order.cards) {
        const name = displayCardName(card.name);
        add({ id: card.id, name, label: name });
    }
    for (const card of order.cards) {
        if (!card.backId) continue;
        const name = displayCardName(card.name);
        add({ id: card.backId, name: `${name} (back)`, label: `${name} - back` });
    }
    if (order.cardback) {
        add({ id: order.cardback, name: "Card back", label: "Shared card back" });
    }
    return images;
}
