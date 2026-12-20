// Paper.js's types only: the library itself is loaded when first needed.
import type {} from "paper/dist/paper-core";
import { makeVertex, roundPoint } from "./geometry";
import type { Point, Vertex } from "./types";

/**
 * Boolean operations on regions bounded by pen-tool paths - adding them
 * together, taking one from another, keeping where they overlap or where
 * they do not - by Paper.js (Jürg Lehni and Jonathan Puckey's vector graphics
 * library). Its operations work on the curves themselves rather than on
 * polygons flattened from them, so every anchor and handle the operation
 * does not reach is kept as it was, and new edges are the other region's own
 * curves: the result is as easy to edit as what it was made from.
 *
 * Paper.js is loaded the first time it is needed, not with the app.
 */

/** What to do with the regions, in turn. */
export type CurveBoolean = "unite" | "subtract" | "intersect" | "exclude";

/** Pieces left narrower than this on average, in mm, are slivers too thin to draw. */
const MIN_WIDTH = 0.1;
/** As are pieces smaller than this, in square mm. */
const MIN_AREA = 0.05;

let scope: Promise<paper.PaperScope> | null = null;

/**
 * Paper.js, loaded and set up once. Its paths need a project, though nothing
 * is drawn: the project's view goes again at once, so it never takes part in
 * the page's key and mouse events, nor asks to be redrawn.
 */
function paperScope(): Promise<paper.PaperScope> {
    scope ??= import("paper/dist/paper-core").then(({ default: paperjs }) => {
        const made = new paperjs.PaperScope();
        made.setup(new made.Size(1, 1));
        made.view.remove();
        made.settings.insertItems = false;
        return made;
    });
    return scope;
}

/** Rings filled even-odd, as one Paper.js path. */
function toPath(paperjs: paper.PaperScope, rings: Vertex[][]): paper.CompoundPath {
    const point = (p: Point | undefined) => (p ? new paperjs.Point(p.x, p.y) : undefined);
    const children = rings
        .filter((ring) => ring.length >= 2)
        .map((ring) => new paperjs.Path({
            segments: ring.map((v) => new paperjs.Segment(new paperjs.Point(v.x, v.y), point(v.handleIn), point(v.handleOut))),
            closed: true,
        }));
    return new paperjs.CompoundPath({ children, fillRule: "evenodd" });
}

function key(p: Point): string {
    const at = roundPoint(p);
    return `${at.x},${at.y}`;
}

/** Whether a piece left is too thin, or too small, to draw. */
function isSliver(path: paper.Path): boolean {
    const area = Math.abs(path.area);
    return area < MIN_AREA || (2 * area) / Math.max(path.length, 1e-9) < MIN_WIDTH;
}

/**
 * A Paper.js result as rings, largest first. Anchors that were smooth before
 * stay smooth; where the cut crosses the edge are corners.
 */
function ringsOf(paperjs: paper.PaperScope, item: paper.PathItem, smooth: Set<string>): Vertex[][] {
    const paths = item instanceof paperjs.CompoundPath ? (item.children as paper.Path[]) : [item as paper.Path];
    const handle = (offset: paper.Point) => (offset.isZero() ? undefined : { x: offset.x, y: offset.y });
    return paths
        .filter((path) => path.segments.length >= 2 && !isSliver(path))
        .sort((a, b) => Math.abs(b.area) - Math.abs(a.area))
        .map((path) => path.segments.map((segment) => {
            const at = roundPoint({ x: segment.point.x, y: segment.point.y });
            return makeVertex(at, {
                handleIn: handle(segment.handleIn),
                handleOut: handle(segment.handleOut),
                smooth: smooth.has(key(at)),
            });
        }));
}

/**
 * The region `operands` make, each a set of rings filled even-odd, with `op`
 * applied to them in turn: the first, then the second added to it, taken from
 * it, and so on. Its rings largest first, slivers too thin to draw left out;
 * nothing if nothing is left.
 */
export async function combineRings(op: CurveBoolean, operands: Vertex[][][]): Promise<Vertex[][]> {
    const paperjs = await paperScope();
    const [first, ...rest] = operands.map((rings) => toPath(paperjs, rings));
    if (!first) return [];
    const result = rest.reduce<paper.PathItem>((sum, next) => sum[op](next, { insert: false }), first);
    const smooth = new Set(operands.flat(2).filter((v) => v.smooth).map(key));
    return ringsOf(paperjs, result, smooth);
}
