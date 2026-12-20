import type { CurveBoolean } from "../utils/cardArt/curveBooleans";
import {
    combinedRings, selectedAreas, stepped, withCombined, withDuplicates, withGroup, withoutGroup,
} from "../utils/cardArt/layerActions";
import { useCardArtStore } from "./cardArtStore";

/**
 * The layers list's commands, on the selected shapes - from its buttons and
 * from the canvas's keys alike. Each is one undo step.
 */

/** How far a duplicate sits from what it copies, in mm. */
export const DUPLICATE_OFFSET = 2;

function selection() {
    const { shapes, selectedIds } = useCardArtStore.getState();
    return { shapes, ids: new Set(selectedIds) };
}

/** Whether there are areas enough among the selected shapes to combine. */
export function canCombine(shapes: { kind: string; id: string }[], selectedIds: string[]): boolean {
    const chosen = new Set(selectedIds);
    return shapes.filter((shape) => shape.kind === "area" && chosen.has(shape.id)).length >= 2;
}

/**
 * Combines the selected areas by `op`. The bottom one keeps its place, name
 * and settings, takes the result and is selected; the others go. Says why if
 * nothing would be left, changing nothing.
 */
export async function combineSelection(op: CurveBoolean): Promise<string | null> {
    const { shapes, ids } = selection();
    const areas = selectedAreas(shapes, ids);
    if (areas.length < 2) return null;
    const rings = await combinedRings(areas, op);
    if (rings.length === 0) {
        return op === "intersect" ? "Nothing would be left: the areas do not all overlap." : "Nothing would be left.";
    }
    const kept = areas[0].id;
    const used = new Set(areas.map((area) => area.id));
    const { commit, select } = useCardArtStore.getState();
    commit((list) => withCombined(list, used, kept, rings));
    select(kept);
    return null;
}

/** Copies of the selected shapes, a little down and right of them, selected. */
export function duplicateSelection(): void {
    const { shapes, ids } = selection();
    const result = withDuplicates(shapes, ids, { x: DUPLICATE_OFFSET, y: DUPLICATE_OFFSET });
    if (result.ids.length === 0) return;
    const { commit, selectShapes } = useCardArtStore.getState();
    commit(() => result.shapes);
    selectShapes(result.ids);
}

/** The selected shapes a step up the stack (1) or down it (-1). */
export function stepSelection(direction: 1 | -1): void {
    const { ids } = selection();
    if (ids.size === 0) return;
    useCardArtStore.getState().commit((list) => stepped(list, ids, direction));
}

/** The selected shapes in a new group together. */
export function groupSelection(): void {
    const { ids } = selection();
    if (ids.size === 0) return;
    useCardArtStore.getState().commit((list) => withGroup(list, ids).shapes);
}

/** The selected shapes out of their groups. */
export function ungroupSelection(): void {
    const { ids } = selection();
    if (ids.size === 0) return;
    useCardArtStore.getState().commit((list) => withoutGroup(list, ids));
}
