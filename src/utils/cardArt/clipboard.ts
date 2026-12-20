import type { Shape } from "./types";

/**
 * Card Art's clipboard: the shapes last copied or cut, kept for the session -
 * so they can be pasted into another project too - and how many times they
 * have been pasted away from the pointer, each paste going a step further on.
 * Shapes are never changed in place, so keeping them is keeping a copy.
 */
let copied: Shape[] = [];
let pastes = 0;

export function copyShapes(shapes: Shape[]): void {
    copied = shapes;
    pastes = 0;
}

export function copiedShapes(): Shape[] {
    return copied;
}

/** Counts a paste made away from the pointer: the first is 1. */
export function countPaste(): number {
    pastes += 1;
    return pastes;
}
