import { defaultFill } from "./patterns";
import type { AreaShape, LineShape, Shape, Vertex } from "./types";

/** The next free "Area 3"-style name, so names stay unique as shapes come and go. */
export function nextShapeName(prefix: string, shapes: Shape[]): string {
    const numbered = new RegExp(`^${prefix} (\\d+)$`);
    let highest = 0;
    for (const shape of shapes) {
        const match = numbered.exec(shape.name);
        if (match) highest = Math.max(highest, Number(match[1]));
    }
    return `${prefix} ${highest + 1}`;
}

export function createArea(ring: Vertex[], shapes: Shape[]): AreaShape {
    return {
        id: crypto.randomUUID(),
        kind: "area",
        name: nextShapeName("Area", shapes),
        rings: [ring],
        fill: defaultFill(),
        outline: true,
    };
}

export function createLine(points: Vertex[], closed: boolean, shapes: Shape[]): LineShape {
    return {
        id: crypto.randomUUID(),
        kind: "line",
        name: nextShapeName("Line", shapes),
        points,
        closed,
    };
}
