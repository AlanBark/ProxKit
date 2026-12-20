import type { Shape } from "./types";

/** A row of the layers list: a shape, or a group of shapes listed together under its name. */
export type LayerItem =
    | { kind: "shape"; shape: Shape }
    | { kind: "group"; name: string; shapes: Shape[] };

/** The lines, or the areas, as the layers list shows them. */
export interface LayerSection {
    kind: Shape["kind"];
    items: LayerItem[];
    /** Every shape in the section, in the order listed. */
    shapes: Shape[];
}

/**
 * The layers list: lines, then areas - lines are always drawn over areas -
 * each with the top of the stack first. A group's shapes are listed together
 * under it, where its top shape is.
 */
export function layerSections(shapes: Shape[]): LayerSection[] {
    return (["line", "area"] as const).map((kind) => {
        const items: LayerItem[] = [];
        const groups = new Map<string, Extract<LayerItem, { kind: "group" }>>();
        for (const shape of shapes.filter((s) => s.kind === kind).reverse()) {
            if (!shape.group) {
                items.push({ kind: "shape", shape });
                continue;
            }
            let group = groups.get(shape.group);
            if (!group) {
                group = { kind: "group", name: shape.group, shapes: [] };
                groups.set(shape.group, group);
                items.push(group);
            }
            group.shapes.push(shape);
        }
        return { kind, items, shapes: items.flatMap((item) => (item.kind === "shape" ? [item.shape] : item.shapes)) };
    });
}

/** The shapes listed from one to the other, both included, for a Shift-click; just `to` if `from` is not listed. */
export function layerRange(sections: LayerSection[], from: string, to: string): string[] {
    const order = sections.flatMap((section) => section.shapes.map((shape) => shape.id));
    const [a, b] = [order.indexOf(from), order.indexOf(to)];
    if (a < 0 || b < 0) return [to];
    return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** `shapes` with those in `ids` hidden - or, if every one of them is hidden already, shown. */
export function toggleHidden(shapes: Shape[], ids: Set<string>): Shape[] {
    const hide = shapes.some((shape) => ids.has(shape.id) && !shape.hidden);
    return shapes.map((shape) => {
        if (!ids.has(shape.id) || !!shape.hidden === hide) return shape;
        if (hide) return { ...shape, hidden: true };
        const shown = { ...shape };
        delete shown.hidden;
        return shown;
    });
}
