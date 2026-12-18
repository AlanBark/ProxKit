/**
 * Card art: pen paths traced over a single card.
 *
 * Every coordinate is in millimetres on the trimmed card, measured from its
 * top-left corner with y running down - the same way round as the artwork, so
 * a point traced over the image needs no conversion. The DXF writer is the one
 * place that turns this into DXF's y-up space.
 */

export interface Point {
    x: number;
    y: number;
}

/**
 * An anchor of a path, as a pen tool places them.
 *
 * The path runs from anchor to anchor. Each segment between two is a cubic
 * Bezier curve shaped by their handles: the one the curve leaves an anchor
 * along (`handleOut`) and the one it arrives along (`handleIn`), each held as
 * an offset from its anchor in mm. A side with no handle leaves straight, so
 * two anchors without handles facing each other are joined by a straight line.
 *
 * A smooth anchor keeps its two handles in line, so the path runs through it
 * without a kink; any other is a corner, whose handles move on their own.
 */
export interface Vertex extends Point {
    handleIn?: Point;
    handleOut?: Point;
    smooth?: boolean;
}

/** Which of an anchor's handles. */
export type HandleSide = "in" | "out";

/**
 * How an area is filled.
 *
 * `type` names an entry in the pattern registry (patterns.ts) and `params`
 * holds that pattern's settings by key. Nothing outside the registry knows
 * what a pattern's settings are, so adding a pattern means adding a registry
 * entry - not a new field here or a new version of the project file.
 */
export interface AreaFill {
    type: string;
    params: Record<string, number>;
}

interface ShapeBase {
    id: string;
    name: string;
    /** Hidden shapes are not drawn on the canvas and are left out of every export. */
    hidden?: boolean;
    /**
     * The group the shape is in, by name: shapes in one group are listed under
     * it, and selected and hidden together. Text tracing puts each line of
     * text in a group of its own.
     */
    group?: string;
}

/**
 * A region of the card that a pattern fills.
 *
 * `rings[0]` is the boundary and any further rings are holes cut out of it.
 * Rings close implicitly - the last point joins the first - and are filled by
 * the even-odd rule, so a hole is simply a ring inside another.
 */
export interface AreaShape extends ShapeBase {
    kind: "area";
    rings: Vertex[][];
    fill: AreaFill;
    /** Whether the boundary is drawn as well as the fill. */
    outline: boolean;
    /**
     * How far inside the area's edge the fill stops, in mm - for a pen's
     * line, which spreads half its width past where it is drawn. None if not
     * given. The outline, if drawn, stays on the edge.
     */
    inset?: number;
    /**
     * The colour it is shown in on the canvas, as a CSS hex colour. Areas of
     * one colour are saved to one DXF file.
     */
    colour?: string;
    /**
     * Changes to the card image inside the area, by setting key - see
     * adjust.ts. Unlike the fill these change the printed card, not the pen.
     */
    adjust?: ImageAdjust;
}

/** Image adjustment settings by key, each a percentage where 0 changes nothing. */
export type ImageAdjust = Record<string, number>;

/** A single pen stroke, such as the centre line of a letter. */
export interface LineShape extends ShapeBase {
    kind: "line";
    points: Vertex[];
    /** Joins the last point back to the first, for letters like O. */
    closed: boolean;
}

export type Shape = AreaShape | LineShape;

/** A vertex of a shape: which ring it is on, and where in that ring. A line has one ring. */
export interface VertexRef {
    ring: number;
    index: number;
}

/** Fewest points that enclose anything. */
export const MIN_AREA_POINTS = 3;
/** Fewest points that make a stroke. */
export const MIN_LINE_POINTS = 2;
