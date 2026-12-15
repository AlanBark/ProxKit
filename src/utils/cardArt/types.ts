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
 * A point a shape is traced through.
 *
 * A curve point (`smooth`) bends the path through it without a kink; any other
 * point is a corner, and two corners side by side are joined by a straight
 * segment. Mixing them is what lets one path run straight along a frame and
 * then curve round a corner of it.
 */
export interface Vertex extends Point {
    smooth?: boolean;
}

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
