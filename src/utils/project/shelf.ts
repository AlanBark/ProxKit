import type { ProjectSummary } from "./browse";
import type { CardArtSummary } from "../cardArt/browse";

/**
 * The home screen's shelf: every project of either kind in one list, newest
 * first, so whatever was worked on last is first to hand.
 */

export type ProjectKind = "print" | "cardArt";
export type ShelfFilter = "all" | ProjectKind;

/** One project on the shelf, whichever kind it is. */
export interface ShelfItem {
    kind: ProjectKind;
    path: string;
    name: string;
    modifiedMs: number;
    coverPath?: string;
    error?: string;
    /** "12 cards", "3 areas · 2 lines" - shown before the date. */
    summary: string;
}

export const KIND_LABELS: Record<ProjectKind, string> = {
    print: "Print and Cut",
    cardArt: "Card Art",
};

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function cardArtSummary(project: CardArtSummary): string {
    const parts = [
        ...(project.areaCount > 0 ? [plural(project.areaCount, "area")] : []),
        ...(project.lineCount > 0 ? [plural(project.lineCount, "line")] : []),
    ];
    return parts.join(" · ") || "Nothing traced";
}

export function shelfItems(projects: ProjectSummary[], cardArt: CardArtSummary[]): ShelfItem[] {
    const items: ShelfItem[] = [
        ...projects.map((project): ShelfItem => ({
            kind: "print",
            path: project.path,
            name: project.name,
            modifiedMs: project.modifiedMs,
            coverPath: project.coverPath,
            error: project.error,
            summary: project.cardCount > 0 ? plural(project.cardCount, "card") : "No cards",
        })),
        ...cardArt.map((project): ShelfItem => ({
            kind: "cardArt",
            path: project.path,
            name: project.name,
            modifiedMs: project.modifiedMs,
            coverPath: project.coverPath,
            error: project.error,
            summary: cardArtSummary(project),
        })),
    ];
    return items.sort((a, b) => b.modifiedMs - a.modifiedMs || a.name.localeCompare(b.name));
}

/** How many items each filter would show. */
export function shelfCounts(items: ShelfItem[]): Record<ShelfFilter, number> {
    return {
        all: items.length,
        print: items.filter((item) => item.kind === "print").length,
        cardArt: items.filter((item) => item.kind === "cardArt").length,
    };
}

/** The items a filter and a search leave showing. The search matches anywhere in the name, in any case. */
export function filterShelf(items: ShelfItem[], filter: ShelfFilter, query: string): ShelfItem[] {
    const needle = query.trim().toLocaleLowerCase();
    return items.filter((item) =>
        (filter === "all" || item.kind === filter)
        && (!needle || item.name.toLocaleLowerCase().includes(needle)));
}
