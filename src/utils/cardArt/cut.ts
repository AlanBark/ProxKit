import { combineRings } from "./curveBooleans";
import { overlapsRings } from "./regions";
import type { AreaShape, Shape, Vertex } from "./types";

/**
 * Cutting part of an area out: taking away what a selection covers, as
 * Photoshop's Delete clears a selection from a layer.
 *
 * The cut works on the curves themselves (see curveBooleans.ts), so the area
 * keeps every anchor and handle of its edge the cut does not reach, and the
 * new edge is the selection's own curves.
 */

/**
 * What is left of `rings` - an area's, filled even-odd - with what `cut`
 * covers taken away; nothing if it covers it all. Slivers left along the
 * cut are dropped.
 */
export function cutRings(rings: Vertex[][], cut: Vertex[][]): Promise<Vertex[][]> {
    return combineRings("subtract", [rings, cut]);
}

/** What is left of each of `areas` with what `cut` covers taken out, by id. */
export async function cutAreas(areas: AreaShape[], cut: Vertex[][]): Promise<Map<string, Vertex[][]>> {
    const left = new Map<string, Vertex[][]>();
    for (const area of areas) left.set(area.id, await cutRings(area.rings, cut));
    return left;
}

/** `shapes` with the areas in `left` given what is left of them. An area cut away entirely goes. */
export function withCuts(shapes: Shape[], left: Map<string, Vertex[][]>): Shape[] {
    if (left.size === 0) return shapes;
    return shapes.flatMap((shape) => {
        const rings = shape.kind === "area" ? left.get(shape.id) : undefined;
        if (!rings) return [shape];
        return rings.length > 0 ? [{ ...shape, rings }] : [];
    });
}

/**
 * The areas a selection would be cut out of: the selected areas it is over;
 * or, if it is over none of them, the one on top under it. Hidden areas are
 * left alone.
 */
export function cutTargets(shapes: Shape[], selectedIds: string[], selection: Vertex[][]): AreaShape[] {
    if (selection.length === 0) return [];
    const under = shapes.filter(
        (shape): shape is AreaShape => shape.kind === "area" && !shape.hidden && overlapsRings(shape, selection)
    );
    const chosen = new Set(selectedIds);
    const selected = under.filter((area) => chosen.has(area.id));
    if (selected.length > 0) return selected;
    // Later shapes are drawn on top.
    return under.length > 0 ? [under[under.length - 1]] : [];
}
