import { combineRings, type CurveBoolean } from "./curveBooleans";
import { nextGroupName, pastedShapes } from "./shapes";
import type { AreaShape, Point, Shape, Vertex } from "./types";

/**
 * What the layers list does to the shapes picked out in it: combining areas,
 * duplicating, moving a step up or down the stack, and grouping. Each takes
 * the shape list and gives back a new one - the same one if nothing changes.
 */

/** The areas among `ids`, bottom of the stack first. */
export function selectedAreas(shapes: Shape[], ids: Set<string>): AreaShape[] {
    return shapes.filter((shape): shape is AreaShape => shape.kind === "area" && ids.has(shape.id));
}

/**
 * The region `op` makes of `areas`, bottom first: all of them added together;
 * the bottom one with the others taken out of it; only where they all
 * overlap; or only where an odd number of them do. Nothing if nothing is left.
 */
export function combinedRings(areas: AreaShape[], op: CurveBoolean): Promise<Vertex[][]> {
    return combineRings(op, areas.map((area) => area.rings));
}

/**
 * `shapes` with the areas in `used` combined into `kept`, which takes `rings`
 * and keeps its place, name and settings; the others go.
 */
export function withCombined(shapes: Shape[], used: Set<string>, kept: string, rings: Vertex[][]): Shape[] {
    return shapes.flatMap((shape) => {
        if (shape.id === kept && shape.kind === "area") return [{ ...shape, rings }];
        return used.has(shape.id) ? [] : [shape];
    });
}

/**
 * `shapes` with copies of those in `ids`, moved by `offset`, just above the
 * top one of them; and the copies' ids.
 */
export function withDuplicates(shapes: Shape[], ids: Set<string>, offset: Point): { shapes: Shape[]; ids: string[] } {
    const originals = shapes.filter((shape) => ids.has(shape.id));
    if (originals.length === 0) return { shapes, ids: [] };
    const copies = pastedShapes(originals, shapes, offset);
    const top = shapes.reduce((at, shape, i) => (ids.has(shape.id) ? i : at), -1);
    return { shapes: [...shapes.slice(0, top + 1), ...copies, ...shapes.slice(top + 1)], ids: copies.map((copy) => copy.id) };
}

/**
 * `shapes` with those in `ids` each a step up the stack (1) or down it (-1),
 * past the next shape of their own kind - areas only stack with areas, as
 * lines are always drawn over them.
 */
export function stepped(shapes: Shape[], ids: Set<string>, direction: 1 | -1): Shape[] {
    const next = [...shapes];
    let changed = false;
    for (const kind of ["area", "line"] as const) {
        const places = shapes.flatMap((shape, i) => (shape.kind === kind ? [i] : []));
        const run = places.map((i) => shapes[i]);
        // From the end they are moving towards, so a block moves as one.
        const order = direction === 1 ? [...run.keys()].reverse() : [...run.keys()];
        for (const i of order) {
            const j = i + direction;
            if (j < 0 || j >= run.length || !ids.has(run[i].id) || ids.has(run[j].id)) continue;
            [run[i], run[j]] = [run[j], run[i]];
            changed = true;
        }
        places.forEach((place, k) => (next[place] = run[k]));
    }
    return changed ? next : shapes;
}

/** `shapes` with those in `ids` put in a new group together; and its name. */
export function withGroup(shapes: Shape[], ids: Set<string>): { shapes: Shape[]; name: string } {
    const name = nextGroupName("Group", shapes);
    if (!shapes.some((shape) => ids.has(shape.id))) return { shapes, name };
    return { shapes: shapes.map((shape) => (ids.has(shape.id) ? { ...shape, group: name } : shape)), name };
}

/** `shapes` with those in `ids` taken out of their groups. */
export function withoutGroup(shapes: Shape[], ids: Set<string>): Shape[] {
    if (!shapes.some((shape) => ids.has(shape.id) && shape.group)) return shapes;
    return shapes.map((shape) => {
        if (!ids.has(shape.id) || !shape.group) return shape;
        const loose = { ...shape };
        delete loose.group;
        return loose;
    });
}
