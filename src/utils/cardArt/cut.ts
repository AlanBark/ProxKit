// Paper.js's types only: the library itself is loaded when first needed.
import type {} from "paper/dist/paper-core";
import { makeVertex, roundPoint } from "./geometry";
import { overlapsRings } from "./regions";
import type { AreaShape, Point, Shape, Vertex } from "./types";

/**
 * Cutting part of an area out: taking away what a selection covers, as
 * Photoshop's Delete clears a selection from a layer.
 *
 * The cut is made by Paper.js (Jürg Lehni and Jonathan Puckey's vector
 * graphics library), whose boolean operations work on the curves themselves
 * rather than on polygons flattened from them. So the area keeps every anchor
 * and handle of its edge the cut does not reach, and the new edge is the
 * selection's own curves - the area stays as easy to edit as it was.
 *
 * Paper.js is loaded the first time something is cut, not with the app.
 */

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
 * What is left of `rings` - an area's, filled even-odd - with what `cut`
 * covers taken away; nothing if it covers it all. Slivers left along the
 * cut are dropped.
 */
export async function cutRings(rings: Vertex[][], cut: Vertex[][]): Promise<Vertex[][]> {
    const paperjs = await paperScope();
    const left = toPath(paperjs, rings).subtract(toPath(paperjs, cut), { insert: false });
    const smooth = new Set([...rings, ...cut].flat().filter((v) => v.smooth).map(key));
    return ringsOf(paperjs, left, smooth);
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
