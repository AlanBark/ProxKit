import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { Button, Tooltip } from "@heroui/react";
import {
    Contrast, Eye, Hand, Maximize, MousePointer2, PenLine, Pentagon, Redo2, ScanText, Scissors, SquareDashed, Undo2, WandSparkles,
    ZoomIn, ZoomOut,
} from "lucide-react";
import { useCardArtStore, type CardArtTool } from "../../stores/cardArtStore";
import { useMarqueeStore } from "../../stores/marqueeStore";
import { duplicateSelection, groupSelection, stepSelection, ungroupSelection } from "../../stores/layerCommands";
import { shownHover, useSmartSelectStore, type ClickKind } from "../../stores/smartSelectStore";
import { useTextReviewStore } from "../../stores/textReviewStore";
import { CARD_DIMENSIONS } from "../../types/card";
import { MTG_CORNER_RADIUS } from "../../utils/pdf/dxfGenerator";
import { toDisplayUrl } from "../../utils/imageSource";
import { tracedLines, wordsInRect } from "../../utils/cardArt/cardText";
import { cutAreas, cutTargets, withCuts } from "../../utils/cardArt/cut";
import { MarqueeBar } from "./MarqueeSelect";
import { MarchingAnts } from "./SelectionParts";
import { SmartSelectBar, SmartSelectionLayer } from "./SmartSelect";
import { TextReviewBar, TextWordsLayer } from "./TextReview";
import { Tip } from "./Tip";
import {
    addHole, curveData, distance, handlePoint, isClosed, isValidVertex, makeVertex, moveHandle, moveVertex,
    nearestSegment, pullHandles, pullVertexHandles, removeVertex, roundPoint, setVertexSmooth, shapeData, shapePaths,
    shapeRings, splitSegment, translateShape,
} from "../../utils/cardArt/geometry";
import { areaFillPaths, areasAbove } from "../../utils/cardArt/patterns";
import { shapesInBox } from "../../utils/cardArt/regions";
import { AREA_COLOURS, LINE_COLOUR, areaColours } from "../../utils/cardArt/shapes";
import { adjustmentMatrix, changesImage, matrixValues } from "../../utils/cardArt/adjust";
import { adjustingAreas } from "../../utils/cardArt/renderImage";
import { createArea, createLine, pastedShapes, shapesCentre } from "../../utils/cardArt/shapes";
import { copiedShapes, copyShapes, countPaste } from "../../utils/cardArt/clipboard";
import {
    MIN_AREA_POINTS, MIN_LINE_POINTS, type AreaShape, type HandleSide, type Point, type Shape, type Vertex, type VertexRef,
} from "../../utils/cardArt/types";

const CARD_WIDTH = CARD_DIMENSIONS.width;
const CARD_HEIGHT = CARD_DIMENSIONS.height;
const CLIP_ID = "card-art-card-clip";
/** Prefix for each adjusting area's clip path and filter. */
const ADJUST_ID = "card-art-adjust";

/** Zoom limits, in screen pixels per millimetre. */
const MIN_SCALE = 1;
const MAX_SCALE = 250;
/** How fast holding Z zooms: by e^(rate x pixels moved up), about double for every 140px. */
const HOLD_ZOOM_RATE = 0.005;
/** Space left around the card when fitting it to the view, in pixels. */
const FIT_PADDING = 32;
/** Screen-pixel distances. */
const HANDLE_RADIUS = 5;
const CLOSE_RADIUS = 8;
const INSERT_RADIUS = 10;
const DRAG_THRESHOLD = 3;
/**
 * How far, in screen pixels, a smart select click may wobble and still be a
 * click. It has nothing to drag, so it can be forgiving - more so than the
 * pen tool, where a drag pulls out handles.
 */
const CLICK_SLOP = 12;
/**
 * Width areas' fills and outlines are previewed at, in mm. Roughly a fine pen,
 * so spacing that looks dark here comes out dark on the card.
 */
const PEN_PREVIEW_MM = 0.3;
/**
 * Lines are drawn as the vector paths they are: a hairline this many screen
 * pixels wide at any zoom, so exactly where one runs can be seen.
 */
const LINE_PX = 1.5;

const DRAFT_COLOUR = "#facc15";
const HANDLE_STROKE = "#0ea5e9";

interface View {
    /** Screen pixels per millimetre. */
    scale: number;
    /** Screen position of the card's top-left corner. */
    x: number;
    y: number;
}

type Drag =
    | { kind: "pan"; pointerId: number; startX: number; startY: number; view: View }
    | {
        kind: "vertex";
        pointerId: number;
        shapeId: string;
        ref: VertexRef;
        /** From the pointer to the point, so grabbing a handle off-centre does not make it jump. */
        offset: Point;
        startX: number;
        startY: number;
        moved: boolean;
    }
    | {
        /** Dragging one of a point's handles. */
        kind: "handle";
        pointerId: number;
        shapeId: string;
        ref: VertexRef;
        side: HandleSide;
        offset: Point;
        startX: number;
        startY: number;
        moved: boolean;
    }
    | {
        /** Alt-dragging from a point: pulls new handles out of it. */
        kind: "pull";
        pointerId: number;
        shapeId: string;
        ref: VertexRef;
        startX: number;
        startY: number;
        moved: boolean;
    }
    | {
        /** Dragging on from a point just placed while drawing: pulls out its handles. */
        kind: "place";
        pointerId: number;
        tool: CardArtTool;
        index: number;
        startX: number;
        startY: number;
        moved: boolean;
    }
    | {
        kind: "move";
        pointerId: number;
        /** The shapes being moved, as they were - all those selected, when one of them was grabbed. */
        shapes: Shape[];
        /** The shape grabbed: a click on it without moving selects just it. */
        grabbed: string;
        startPoint: Point;
        startX: number;
        startY: number;
        moved: boolean;
    }
    | {
        /** Dragging out a box to select the shapes, or found words, inside it. */
        kind: "marquee";
        of: "shapes" | "words";
        pointerId: number;
        startPoint: Point;
        startX: number;
        startY: number;
        /** Shift adds what it takes in to the selection rather than replacing it. */
        adding: boolean;
        /** The shape it started on with Shift held: picked out or dropped if this is only a click. */
        toggles?: string;
        moved: boolean;
    }
    | {
        /** A box of the marquee, added to the region, taken from it or starting it again. */
        kind: "region";
        pointerId: number;
        startPoint: Point;
        startX: number;
        startY: number;
        /** What the box does: from the keys held as it started. */
        click: ClickKind;
        moved: boolean;
    }
    | {
        /** A click of smart select. Dragged away, it is no click. */
        kind: "smart";
        pointerId: number;
        startPoint: Point;
        startX: number;
        startY: number;
        /** What the click does: from the keys held as it started. */
        click: ClickKind;
        moved: boolean;
    };

/** A zoom made by holding Z and moving the pointer up or down. */
interface ZoomAnchor {
    /** The point zoomed about, in container pixels: where the pointer was when it started. */
    x: number;
    y: number;
    /** The view it started from. */
    from: View;
    /** The view it last set, to tell when the wheel or Fit has moved it since. */
    last: View;
    /** The pointer's height at the last move, for which way it is going. */
    pointerY: number;
}

const TOOL_KEYS: Record<string, CardArtTool> = {
    v: "select",
    a: "area",
    o: "hole",
    l: "line",
    h: "pan",
    w: "smart",
    m: "marquee",
};

/** What a smart select click does with these keys held: Alt cuts out, Shift adds, else it starts again. */
function clickKind(event: { altKey: boolean; shiftKey: boolean }): ClickKind {
    return event.altKey ? "subtract" : event.shiftKey ? "add" : "new";
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** SVG path data for straight lines through `points`. */
function polylineData(points: Point[], closed: boolean): string {
    if (points.length === 0) return "";
    const [first, ...rest] = points;
    return `M${first.x} ${first.y}${rest.map((p) => `L${p.x} ${p.y}`).join("")}${closed ? "Z" : ""}`;
}

/** Fits the card and its bleed into a box of this size, centred. */
function fitView(width: number, height: number, bleed: number): View {
    const scale = clamp(
        Math.min(
            (width - 2 * FIT_PADDING) / (CARD_WIDTH + 2 * bleed),
            (height - 2 * FIT_PADDING) / (CARD_HEIGHT + 2 * bleed)
        ),
        MIN_SCALE,
        MAX_SCALE
    );
    return { scale, x: (width - CARD_WIDTH * scale) / 2, y: (height - CARD_HEIGHT * scale) / 2 };
}

/** Zooms by `factor` keeping the screen point (sx, sy) fixed over the same spot on the card. */
function zoomAt(view: View, factor: number, sx: number, sy: number): View {
    const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
    const cardX = (sx - view.x) / view.scale;
    const cardY = (sy - view.y) / view.scale;
    return { scale, x: sx - cardX * scale, y: sy - cardY * scale };
}

function sameView(a: View, b: View): boolean {
    return a.scale === b.scale && a.x === b.x && a.y === b.y;
}

/** One area's change to the image, ready to draw: where it applies and the filter's matrix. */
interface AdjustedLayer {
    id: string;
    /** The area's path, holes included, in card mm. */
    d: string;
    values: string;
    /** The area's bounding box - all the filter has to cover. */
    box: { x: number; y: number; width: number; height: number };
}

function adjustedLayers(shapes: Shape[]): AdjustedLayer[] {
    return adjustingAreas(shapes).map((area) => {
        const rings = shapePaths(area);
        const xs = rings.flatMap((ring) => ring.map((p) => p.x));
        const ys = rings.flatMap((ring) => ring.map((p) => p.y));
        const x = Math.min(...xs);
        const y = Math.min(...ys);
        return {
            id: area.id,
            d: shapeData(area),
            values: matrixValues(adjustmentMatrix(area.adjust)),
            box: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
        };
    });
}

/** How far each paste made away from the pointer goes on from the last, in mm. */
const PASTE_STEP = 2;

/** Elements whose keys belong to them, not to the canvas. */
const OWNS_KEYS = "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='listbox'], [role='menu']";

/** The box being dragged out to select the shapes inside it. */
function SelectionBox({ corners: [a, b] }: { corners: [Point, Point] }) {
    return (
        <rect
            x={Math.min(a.x, b.x)}
            y={Math.min(a.y, b.y)}
            width={Math.abs(b.x - a.x)}
            height={Math.abs(b.y - a.y)}
            fill={HANDLE_STROKE}
            fillOpacity={0.08}
            stroke={HANDLE_STROKE}
            strokeWidth={1}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
        />
    );
}

/** No areas on top. */
const NOTHING_ABOVE: AreaShape[] = [];

/**
 * One shape as it will be drawn: fill and outline at pen width, plus a faint
 * tint (areas) or a wide invisible stroke (lines) to click on. Areas are each
 * shown in their own `colour`, filled only where the areas `above` them leave
 * them showing.
 */
const ShapeView = memo(function ShapeView({ shape, selected, colour, above }: {
    shape: Shape;
    selected: boolean;
    colour: string;
    above: AreaShape[];
}) {
    const fill = useMemo(() => (shape.kind === "area" ? areaFillPaths(shape, above) : []), [shape, above]);
    const fillData = useMemo(() => fill.map((segment) => polylineData(segment, false)).join(""), [fill]);
    // Drawn as the curves they are, not flattened.
    const outline = useMemo(() => shapeData(shape), [shape]);

    if (shape.kind === "area") {
        const boundary = outline;
        // An area that changes the image is left untinted, so what shows
        // through is what will print. It is still there to click on.
        const tint = changesImage(shape.adjust) ? 0 : selected ? 0.2 : 0.08;
        return (
            <g>
                <path
                    d={boundary}
                    fill={colour}
                    fillOpacity={tint}
                    fillRule="evenodd"
                    // Only the card is drawn on.
                    clipPath={`url(#${CLIP_ID})`}
                    data-shape={shape.id}
                />
                {fillData && (
                    <path
                        d={fillData}
                        fill="none"
                        stroke={colour}
                        strokeWidth={PEN_PREVIEW_MM}
                        strokeLinecap="round"
                        pointerEvents="none"
                    />
                )}
                {shape.outline ? (
                    <path
                        d={boundary}
                        fill="none"
                        stroke={colour}
                        strokeWidth={PEN_PREVIEW_MM}
                        strokeLinejoin="round"
                        pointerEvents="none"
                    />
                ) : (
                    // Not drawn by the pen, but the area still needs an edge on screen.
                    <path
                        d={boundary}
                        fill="none"
                        stroke={colour}
                        strokeOpacity={0.7}
                        strokeWidth={1}
                        strokeDasharray="4 3"
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                    />
                )}
            </g>
        );
    }

    const d = outline;
    return (
        <g>
            {selected && (
                <path
                    d={d}
                    fill="none"
                    stroke={LINE_COLOUR}
                    strokeOpacity={0.35}
                    strokeWidth={7}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                />
            )}
            <path
                d={d}
                fill="none"
                stroke={LINE_COLOUR}
                strokeWidth={LINE_PX}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
                data-line-path={shape.id}
            />
            <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={12}
                vectorEffect="non-scaling-stroke"
                pointerEvents="stroke"
                data-shape={shape.id}
            />
        </g>
    );
});

/** A point drawn by its kind: a circle for a smooth point, a square for a corner. */
function VertexMark({ point, radius, fill, stroke, strokeWidth, strokeOpacity, vertexKey }: {
    point: Vertex;
    radius: number;
    fill: string;
    stroke: string;
    strokeWidth: number;
    strokeOpacity?: number;
    /** Makes the mark a handle: "ring:index", read back when it is pressed. */
    vertexKey?: string;
}) {
    const common = {
        fill,
        stroke,
        strokeWidth,
        strokeOpacity,
        vectorEffect: "non-scaling-stroke" as const,
        "data-vertex": vertexKey,
        style: vertexKey ? { cursor: "move" } : undefined,
    };
    if (point.smooth) return <circle cx={point.x} cy={point.y} r={radius} {...common} />;
    // A square reads as larger than a circle of the same width.
    const half = radius * 0.85;
    return <rect x={point.x - half} y={point.y - half} width={2 * half} height={2 * half} {...common} />;
}

/** A handle of a point: a line out to a knob, which drags it if it has a key. */
function HandleMark({ vertex, side, radius, handleKey }: {
    vertex: Vertex;
    side: HandleSide;
    radius: number;
    /** "ring:index:side", read back when it is pressed. */
    handleKey?: string;
}) {
    const end = handlePoint(vertex, side);
    if (!end) return null;
    return (
        <g>
            <line
                x1={vertex.x}
                y1={vertex.y}
                x2={end.x}
                y2={end.y}
                stroke={HANDLE_STROKE}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
            />
            <circle
                cx={end.x}
                cy={end.y}
                r={radius * 0.7}
                fill={HANDLE_STROKE}
                stroke="#ffffff"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                data-handle={handleKey}
                style={handleKey ? { cursor: "move" } : undefined}
            />
        </g>
    );
}

/**
 * Draggable points of the selected shape, a constant size on screen. As with
 * a pen tool, the handles shown are the chosen point's, and its neighbours'
 * that shape the segments either side of it.
 */
function Handles({ shape, scale, activeVertex }: {
    shape: Shape;
    scale: number;
    activeVertex: VertexRef | null;
}) {
    const rings = shapeRings(shape);
    const closed = isClosed(shape);
    const radius = HANDLE_RADIUS / scale;

    const shown: { ring: number; index: number; side: HandleSide }[] = [];
    if (activeVertex) {
        const { ring, index } = activeVertex;
        const n = rings[ring].length;
        shown.push({ ring, index, side: "in" }, { ring, index, side: "out" });
        if (index > 0 || closed) shown.push({ ring, index: (index - 1 + n) % n, side: "out" });
        if (index < n - 1 || closed) shown.push({ ring, index: (index + 1) % n, side: "in" });
    }

    return (
        <g>
            {rings.map((ring, r) => ring.map((point, i) => (
                <VertexMark
                    key={`${r}:${i}`}
                    point={point}
                    radius={radius}
                    fill={activeVertex?.ring === r && activeVertex.index === i ? DRAFT_COLOUR : "#ffffff"}
                    stroke={HANDLE_STROKE}
                    strokeWidth={1.5}
                    vertexKey={`${r}:${i}`}
                />
            )))}
            {shown.map(({ ring, index, side }) => (
                <HandleMark
                    key={`${ring}:${index}:${side}`}
                    vertex={rings[ring][index]}
                    side={side}
                    radius={radius}
                    handleKey={`${ring}:${index}:${side}`}
                />
            ))}
        </g>
    );
}

/**
 * The shape being traced, with a rubber band to the pointer - curving as the
 * last point's handle says - and that point's handles while they are pulled out.
 */
function DraftView({ points, cursor, closes, canClose, scale }: {
    points: Vertex[];
    cursor: Point | null;
    closes: boolean;
    canClose: boolean;
    scale: number;
}) {
    if (points.length === 0) return null;
    const radius = 3 / scale;
    const last = points[points.length - 1];
    const path = curveData(cursor ? [...points, makeVertex(cursor)] : points, false);

    return (
        <g pointerEvents="none">
            {closes && cursor && points.length >= 2 && (
                <path
                    d={polylineData([cursor, points[0]], false)}
                    fill="none"
                    stroke={DRAFT_COLOUR}
                    strokeOpacity={0.5}
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    vectorEffect="non-scaling-stroke"
                />
            )}
            <path
                d={path}
                fill="none"
                stroke={DRAFT_COLOUR}
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
            />
            <HandleMark vertex={last} side="in" radius={HANDLE_RADIUS / scale} />
            <HandleMark vertex={last} side="out" radius={HANDLE_RADIUS / scale} />
            {points.map((point, i) => (
                <VertexMark
                    key={i}
                    point={point}
                    radius={i === 0 && canClose ? radius * 2 : radius}
                    fill={i === 0 ? DRAFT_COLOUR : "#ffffff"}
                    stroke="#000000"
                    strokeOpacity={0.6}
                    strokeWidth={1}
                />
            ))}
        </g>
    );
}

function ToolButton({ name, keys, isActive, isDisabled, disabledNote, onPress, children }: {
    name: string;
    keys: string;
    isActive: boolean;
    isDisabled?: boolean;
    disabledNote?: string;
    onPress: () => void;
    children: ReactNode;
}) {
    return (
        <Tooltip
            content={<Tip name={name} keys={keys} note={isDisabled ? disabledNote : undefined} />}
            placement="bottom"
            delay={400}
        >
            {/* A disabled button cannot show a tooltip; the span can. */}
            <span className="flex">
                <Button
                    isIconOnly
                    size="sm"
                    radius="sm"
                    variant={isActive ? "solid" : "flat"}
                    color={isActive ? "primary" : "default"}
                    aria-label={name}
                    aria-pressed={isActive}
                    isDisabled={isDisabled}
                    onPress={onPress}
                >
                    {children}
                </Button>
            </span>
        </Tooltip>
    );
}

function IconButton({ name, keys, isDisabled, isActive, onPress, children }: {
    name: string;
    keys?: string;
    isDisabled?: boolean;
    isActive?: boolean;
    onPress: () => void;
    children: ReactNode;
}) {
    return (
        <Tooltip content={<Tip name={name} keys={keys} />} placement="bottom" delay={400}>
            <Button
                isIconOnly
                size="sm"
                radius="sm"
                variant={isActive ? "solid" : "flat"}
                aria-label={name}
                aria-pressed={isActive}
                isDisabled={isDisabled}
                onPress={onPress}
            >
                {children}
            </Button>
        </Tooltip>
    );
}

/**
 * The card image, with each adjusting area's part of it redrawn through that
 * area's filter. Every layer starts from the original image, so where areas
 * overlap the later one wins - as in the exported image.
 */
function Artwork({ url, bleed, layers, onError }: {
    url: string;
    bleed: number;
    layers: AdjustedLayer[];
    onError?: () => void;
}) {
    const placement = {
        href: url,
        x: -bleed,
        y: -bleed,
        width: CARD_WIDTH + 2 * bleed,
        height: CARD_HEIGHT + 2 * bleed,
        preserveAspectRatio: "none",
    };
    return (
        <>
            <image {...placement} onError={onError} />
            {layers.map((layer) => (
                <image
                    key={layer.id}
                    {...placement}
                    clipPath={`url(#${ADJUST_ID}-clip-${layer.id})`}
                    filter={`url(#${ADJUST_ID}-filter-${layer.id})`}
                />
            ))}
        </>
    );
}

/**
 * The card art editing surface.
 *
 * An SVG whose content is laid out in card millimetres under one transform,
 * so shapes, artwork and pointer all share a coordinate space and zooming is
 * a single number. The artwork is the full image with its bleed: dimmed
 * outside the card, clipped to the card's rounded corners inside it.
 */
export function CardArtCanvas() {
    const containerRef = useRef<HTMLDivElement>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    const dragRef = useRef<Drag | null>(null);
    // When the last shape was finished, so the rest of the double-click that
    // finished it does not start another.
    const finishedAt = useRef(0);
    // Set while Z is held. The anchor is placed where the pointer first moves.
    const zoomHold = useRef<{ anchor: ZoomAnchor | null } | null>(null);

    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    // Null while the card is fitted to the view - it then follows resizes.
    const [view, setView] = useState<View | null>(null);
    const [draft, setDraft] = useState<{ tool: CardArtTool; points: Vertex[] }>({ tool: "select", points: [] });
    const [cursor, setCursor] = useState<Point | null>(null);
    const [vertex, setVertex] = useState<{ shapeId: string; ref: VertexRef } | null>(null);
    const [spaceHeld, setSpaceHeld] = useState(false);
    // The cursor while Z is held, following which way the pointer is going.
    const [zoomCursor, setZoomCursor] = useState<"zoom-in" | "zoom-out" | null>(null);
    const [isPanning, setIsPanning] = useState(false);
    const [dimArt, setDimArt] = useState(false);
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    // Opposite corners of the box being dragged out to select found words.
    const [marquee, setMarquee] = useState<[Point, Point] | null>(null);

    const image = useCardArtStore((s) => s.image);
    const bleed = useCardArtStore((s) => s.bleed);
    const shapes = useCardArtStore((s) => s.shapes);
    const selectedId = useCardArtStore((s) => s.selectedId);
    const selectedIds = useCardArtStore((s) => s.selectedIds);
    const tool = useCardArtStore((s) => s.tool);
    const canUndo = useCardArtStore((s) => s.past.length > 0 || s.editStart !== null);
    const canRedo = useCardArtStore((s) => s.future.length > 0);
    const select = useCardArtStore((s) => s.select);
    const selectShapes = useCardArtStore((s) => s.selectShapes);
    const setTool = useCardArtStore((s) => s.setTool);
    const commit = useCardArtStore((s) => s.commit);
    const preview = useCardArtStore((s) => s.preview);
    const endPreview = useCardArtStore((s) => s.endPreview);
    const undo = useCardArtStore((s) => s.undo);
    const createBackground = useCardArtStore((s) => s.createBackground);
    const arrange = useCardArtStore((s) => s.arrange);
    const redo = useCardArtStore((s) => s.redo);

    const reviewStatus = useTextReviewStore((s) => s.status);
    const reviewSize = useTextReviewStore((s) => s.size);
    const words = useTextReviewStore((s) => s.words);
    const selectedWords = useTextReviewStore((s) => s.selected);
    const canUndoWords = useTextReviewStore((s) => s.past.length > 0);
    const canRedoWords = useTextReviewStore((s) => s.future.length > 0);
    const startReview = useTextReviewStore((s) => s.start);
    const selectWords = useTextReviewStore((s) => s.select);
    const selectAllWords = useTextReviewStore((s) => s.selectAll);
    const deleteWords = useTextReviewStore((s) => s.deleteSelected);
    const undoWords = useTextReviewStore((s) => s.undo);
    const redoWords = useTextReviewStore((s) => s.redo);
    const cancelReview = useTextReviewStore((s) => s.cancel);

    const smartMode = useSmartSelectStore((s) => s.mode);
    const smartRings = useSmartSelectStore((s) => s.rings);
    const smartPieces = useSmartSelectStore((s) => s.pieces);
    const smartSeeds = useSmartSelectStore((s) => s.seeds);
    const hoverSmart = useSmartSelectStore((s) => s.hoverAt);
    const openSmart = useSmartSelectStore((s) => s.open);
    const closeSmart = useSmartSelectStore((s) => s.close);
    const setSmartMode = useSmartSelectStore((s) => s.setMode);
    const clickSmart = useSmartSelectStore((s) => s.click);
    const undoSmartClick = useSmartSelectStore((s) => s.undoClick);
    const pickSmart = useSmartSelectStore((s) => s.pick);
    const clearSmart = useSmartSelectStore((s) => s.clear);
    // Where the pointer last was over the canvas, in card mm, for pasting there.
    const pointerAt = useRef<Point | null>(null);
    const marqueeRings = useMarqueeStore((s) => s.rings);
    const marqueeBoxes = useMarqueeStore((s) => s.boxes);
    const dragMarquee = useMarqueeStore((s) => s.drag);
    const undoMarqueeBox = useMarqueeStore((s) => s.undoBox);
    const clearMarquee = useMarqueeStore((s) => s.clear);
    const smartStarted = smartPieces.length > 0 || smartSeeds.length > 0;
    // What a click would do with the keys held now, for the preview's colour.
    const smartKind = useSmartSelectStore((s) => s.kind);
    const setSmartKind = useSmartSelectStore((s) => s.setKind);
    const shownSmartHover = useSmartSelectStore(shownHover);

    const imageUrl = useMemo(() => toDisplayUrl(image), [image]);
    const imageFailed = !!imageUrl && failedUrl === imageUrl;
    const layers = useMemo(() => adjustedLayers(shapes), [shapes]);
    const colours = useMemo(() => areaColours(shapes), [shapes]);
    const above = useMemo(() => areasAbove(shapes), [shapes]);
    const hiddenCount = shapes.filter((shape) => shape.hidden).length;

    const activeView = view ?? (size && size.width > 0 && size.height > 0
        ? fitView(size.width, size.height, bleed)
        : null);

    // Pointer and wheel handlers read the view between renders; a ref keeps
    // fast wheel events from zooming from a stale one.
    const viewRef = useRef<View | null>(activeView);
    useLayoutEffect(() => {
        viewRef.current = activeView;
    });

    const selected = shapes.find((shape) => shape.id === selectedId) ?? null;
    const chosen = useMemo(() => new Set(selectedIds), [selectedIds]);
    const holeTarget = selected?.kind === "area" ? selected : null;
    const hasHoleTarget = !!holeTarget;
    const drawing = tool === "area" || tool === "line" || (tool === "hole" && hasHoleTarget);
    const closes = tool === "area" || tool === "hole";
    // The draft belongs to the tool it was started with; switching tools drops it.
    const draftPoints = draft.tool === tool ? draft.points : [];
    const activeVertex = vertex && selected && vertex.shapeId === selected.id && isValidVertex(selected, vertex.ref)
        ? vertex.ref
        : null;

    // A hole is cut into the selected area, so with no area selected - after
    // an undo, or picking a line from the list - hole mode has nothing to do.
    useEffect(() => {
        if (tool === "hole" && !hasHoleTarget) setTool("select");
    }, [tool, hasHoleTarget, setTool]);

    // The text tool is on exactly while its review is: picking another tool
    // drops the review, and the review ending - traced or cancelled - puts the
    // select tool back.
    const reviewing = reviewStatus !== null;
    useEffect(() => {
        if (tool !== "text" && reviewing) cancelReview();
        else if (tool === "text" && !reviewing) setTool("select");
    }, [tool, reviewing, cancelReview, setTool]);
    useEffect(() => cancelReview, [cancelReview]);

    // The text is found in the image file itself, so it has to be one on disk.
    const imagePath = image?.kind === "path" ? image.path : null;

    // Smart select reads the image file too. It is on for the card's image
    // while its tool is, and starts over if the image or its bleed changes.
    useEffect(() => {
        if (tool !== "smart") return;
        if (imagePath) openSmart(imagePath, bleed);
        else setTool("select");
    }, [tool, imagePath, bleed, openSmart, setTool]);
    useEffect(() => {
        if (tool !== "smart") closeSmart();
    }, [tool, closeSmart]);
    useEffect(() => closeSmart, [closeSmart]);
    // The marquee's region goes with the tool.
    useEffect(() => {
        if (tool !== "marquee") clearMarquee();
    }, [tool, clearMarquee]);

    /** The selection as a new area, selected. The tool stays on for the next. */
    const makeSmartArea = () => {
        const rings = useSmartSelectStore.getState().take();
        if (!rings) return;
        const area: AreaShape = { ...createArea(rings[0], useCardArtStore.getState().shapes), rings };
        commit((list) => [...list, area]);
        select(area.id);
    };

    // The areas the smart selection, or the marquee's region, would be cut out of.
    const smartTargets = useMemo(
        () => (tool === "smart" ? cutTargets(shapes, selectedIds, smartRings) : []),
        [tool, shapes, selectedIds, smartRings]
    );
    const marqueeTargets = useMemo(
        () => (tool === "marquee" ? cutTargets(shapes, selectedIds, marqueeRings) : []),
        [tool, shapes, selectedIds, marqueeRings]
    );

    /** The areas a region would be cut out of, as the shapes are now. */
    const targetsNow = (rings: Vertex[][]) => {
        const { shapes: now, selectedIds: chosen } = useCardArtStore.getState();
        return cutTargets(now, chosen, rings);
    };

    /** Cuts `cut` out of `targets`, and selects what is left of them. One undo step. */
    const cutOut = async (targets: AreaShape[], cut: Vertex[][]) => {
        const left = await cutAreas(targets, cut);
        commit((list) => withCuts(list, left));
        const kept = useCardArtStore.getState().shapes.filter((shape) => left.has(shape.id));
        selectShapes(kept.map((shape) => shape.id));
    };

    /**
     * Cuts the smart selection out of the areas under it, as Delete clears a
     * selection in Photoshop - a little past its edge, so no strip is left.
     */
    const cutSmartSelection = async () => {
        const targets = targetsNow(useSmartSelectStore.getState().rings);
        if (targets.length === 0) return;
        const cut = await useSmartSelectStore.getState().cutShape();
        if (!cut) return;
        await cutOut(targets, cut);
        clearSmart();
    };

    /**
     * An Alt-click with nothing selected: cuts the object clicked out of the
     * area under it, a little past its edge, as Delete would once selected.
     */
    const cutObjectAt = async (point: Point) => {
        const cut = await useSmartSelectStore.getState().cutShapeAt(point);
        if (!cut) return;
        const targets = targetsNow(cut);
        if (targets.length > 0) await cutOut(targets, cut);
    };

    // With nothing selected, Alt previews what a click would cut out of the
    // area under it - only where there is an area to cut.
    const altCutTargets = useMemo(
        () => (tool === "smart" && !smartStarted && smartKind === "subtract" && shownSmartHover
            ? cutTargets(shapes, selectedIds, shownSmartHover.rings)
            : []),
        [tool, smartStarted, smartKind, shownSmartHover, shapes, selectedIds]
    );
    const smartPreview = !smartStarted && smartKind === "subtract" && altCutTargets.length === 0 ? null : shownSmartHover;

    /** Cuts the marquee's region out of the areas under it, exactly as boxed. */
    const cutMarquee = async () => {
        const rings = useMarqueeStore.getState().rings;
        const targets = targetsNow(rings);
        if (targets.length === 0) return;
        await cutOut(targets, rings);
        clearMarquee();
    };

    /**
     * Pastes the shapes last copied, selected, ready to move: centred on the
     * pointer if it is over the canvas, otherwise a step on from the last
     * paste - or, `inPlace`, just where they were.
     */
    const paste = (inPlace: boolean) => {
        const copied = copiedShapes();
        if (copied.length === 0) return;
        let offset = { x: 0, y: 0 };
        const centre = shapesCentre(copied);
        if (!inPlace && centre && pointerAt.current) {
            offset = { x: pointerAt.current.x - centre.x, y: pointerAt.current.y - centre.y };
        } else if (!inPlace) {
            const step = countPaste() * PASTE_STEP;
            offset = { x: step, y: step };
        }
        const pasted = pastedShapes(copied, useCardArtStore.getState().shapes, offset);
        commit((list) => [...list, ...pasted]);
        if (tool !== "select") setTool("select");
        setVertex(null);
        selectShapes(pasted.map((shape) => shape.id));
    };

    /** The marquee's region as a new area, selected. The tool stays on for the next. */
    const makeMarqueeArea = () => {
        const rings = useMarqueeStore.getState().take();
        if (!rings) return;
        const area: AreaShape = { ...createArea(rings[0], useCardArtStore.getState().shapes), rings };
        commit((list) => [...list, area]);
        select(area.id);
    };

    /** Finds the words on the card, to choose which to trace. */
    const startText = () => {
        if (!imagePath) return;
        select(null);
        setVertex(null);
        void startReview(imagePath, bleed);
        setTool("text");
    };

    const traceText = async () => {
        const traced = await useTextReviewStore.getState().trace(useCardArtStore.getState().bleed);
        if (!traced) return;
        const { shapes: current, bleed: currentBleed } = useCardArtStore.getState();
        const lines = tracedLines(traced, currentBleed, current);
        if (lines.length > 0) commit((list) => [...list, ...lines]);
    };

    const updateView = (next: View) => {
        viewRef.current = next;
        setView(next);
    };

    const zoomBy = (factor: number) => {
        const current = viewRef.current;
        if (!current || !size) return;
        updateView(zoomAt(current, factor, size.width / 2, size.height / 2));
    };

    const endZoomHold = () => {
        zoomHold.current = null;
        setZoomCursor(null);
    };

    /** While Z is held: zooms in as the pointer goes up and out as it goes down. */
    const zoomWithPointer = (hold: { anchor: ZoomAnchor | null }, event: { clientX: number; clientY: number }) => {
        const element = containerRef.current;
        const current = viewRef.current;
        if (!element || !current) return;
        const rect = element.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const anchor = hold.anchor;
        // Starts where the pointer first moves - and again if the wheel or Fit has moved the view since.
        if (!anchor || !sameView(anchor.last, current)) {
            hold.anchor = { x, y, from: current, last: current, pointerY: y };
            return;
        }
        if (y !== anchor.pointerY) setZoomCursor(y < anchor.pointerY ? "zoom-in" : "zoom-out");
        anchor.pointerY = y;
        // Always from the starting view, so going back to the same height goes back to the same zoom.
        anchor.last = zoomAt(anchor.from, Math.exp((anchor.y - y) * HOLD_ZOOM_RATE), anchor.x, anchor.y);
        updateView(anchor.last);
    };

    useEffect(() => {
        const element = containerRef.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // Native listener: React's wheel handler is passive and cannot stop the
    // webview from scrolling or zooming the whole page.
    useEffect(() => {
        const element = containerRef.current;
        if (!element) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const current = viewRef.current;
            if (!current) return;
            const rect = element.getBoundingClientRect();
            const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
            const factor = Math.exp(-clamp(delta, -200, 200) * 0.002);
            const next = zoomAt(current, factor, event.clientX - rect.left, event.clientY - rect.top);
            viewRef.current = next;
            setView(next);
        };
        element.addEventListener("wheel", onWheel, { passive: false });
        return () => element.removeEventListener("wheel", onWheel);
    }, []);

    const toCard = (event: { clientX: number; clientY: number }): Point | null => {
        const current = viewRef.current;
        const element = containerRef.current;
        if (!current || !element) return null;
        const rect = element.getBoundingClientRect();
        return {
            x: (event.clientX - rect.left - current.x) / current.scale,
            y: (event.clientY - rect.top - current.y) / current.scale,
        };
    };

    const finishDraft = (closed: boolean) => {
        const points = draftPoints;
        if (tool === "line") {
            if (points.length < (closed ? MIN_AREA_POINTS : MIN_LINE_POINTS)) return;
            const line = createLine(points, closed, shapes);
            commit((list) => [...list, line]);
            select(line.id);
        } else if (tool === "area") {
            if (points.length < MIN_AREA_POINTS) return;
            const area = createArea(points, shapes);
            commit((list) => [...list, area]);
            select(area.id);
        } else if (tool === "hole") {
            if (points.length < MIN_AREA_POINTS || !holeTarget) return;
            const targetId = holeTarget.id;
            commit((list) => list.map((shape) => (shape.id === targetId ? addHole(shape, points) : shape)));
            setTool("select");
        } else {
            return;
        }
        finishedAt.current = performance.now();
        setDraft({ tool, points: [] });
    };

    const toggleVertex = (shape: Shape, ref: VertexRef) => {
        const current = shapeRings(shape)[ref.ring]?.[ref.index];
        if (!current) return;
        const targetId = shape.id;
        commit((list) => list.map((s) => (s.id === targetId ? setVertexSmooth(s, ref, !current.smooth) : s)));
    };

    const deleteSelection = () => {
        if (selected && activeVertex) {
            const targetId = selected.id;
            const result = removeVertex(selected, activeVertex);
            commit((list) => (result
                ? list.map((shape) => (shape.id === targetId ? result : shape))
                : list.filter((shape) => shape.id !== targetId)));
            setVertex(null);
            return;
        }
        if (selectedIds.length === 0) return;
        const gone = new Set(selectedIds);
        commit((list) => list.filter((shape) => !gone.has(shape.id)));
        select(null);
    };

    // Keyboard shortcuts. Re-bound every render so they see current state.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(OWNS_KEYS)) return;
            // Keys that would also press a focused button only act once the
            // canvas, or nothing in particular, has focus.
            const onCanvas = !target || target === document.body || !!svgRef.current?.contains(target);
            // The layers list picks out shapes for the canvas's keys too.
            const inLayers = !!target?.closest("[data-canvas-keys]");
            const key = event.key;
            const mod = event.ctrlKey || event.metaKey;

            // While reviewing found text, undo and redo work on deleting words.
            const [undoStep, redoStep] = tool === "text" ? [undoWords, redoWords] : [undo, redo];
            if (mod && key.toLowerCase() === "z") {
                event.preventDefault();
                // Z already held for zooming, repeating with Ctrl now down - not an undo.
                if (zoomHold.current) return;
                if (drawing && draftPoints.length > 0) {
                    setDraft({ tool, points: draftPoints.slice(0, -1) });
                } else if (tool === "smart" && smartStarted && !event.shiftKey) {
                    undoSmartClick();
                } else if (tool === "marquee" && marqueeBoxes.length > 0 && !event.shiftKey) {
                    undoMarqueeBox();
                } else if (event.shiftKey) {
                    redoStep();
                } else {
                    undoStep();
                }
                return;
            }
            if (mod && key.toLowerCase() === "y") {
                event.preventDefault();
                redoStep();
                return;
            }
            // Copy, cut and paste shapes. Not while reviewing found text, nor
            // over text picked out on the page, which copies as text does.
            if (mod && ["c", "x", "v"].includes(key.toLowerCase()) && tool !== "text") {
                if (key.toLowerCase() === "v") {
                    if (copiedShapes().length === 0) return;
                    event.preventDefault();
                    paste(event.shiftKey);
                    return;
                }
                if (window.getSelection()?.toString()) return;
                const picked = shapes.filter((shape) => chosen.has(shape.id));
                if (picked.length === 0) return;
                event.preventDefault();
                copyShapes(picked);
                if (key.toLowerCase() === "x") {
                    commit((list) => list.filter((shape) => !chosen.has(shape.id)));
                    setVertex(null);
                }
                return;
            }
            // Ctrl+Shift+] and [, as in Photoshop and Illustrator; by the key's
            // place, since Shift turns them into braces on some layouts.
            if (mod && event.shiftKey && (event.code === "BracketRight" || event.code === "BracketLeft")) {
                if (tool !== "select") return;
                event.preventDefault();
                arrange(event.code === "BracketRight" ? "front" : "back");
                return;
            }
            // Without Shift, a step at a time, as in Illustrator; then the
            // layers list's other keys: duplicate, group and ungroup.
            if (mod && (event.code === "BracketRight" || event.code === "BracketLeft") && tool !== "text") {
                event.preventDefault();
                stepSelection(event.code === "BracketRight" ? 1 : -1);
                return;
            }
            if (mod && !event.shiftKey && key.toLowerCase() === "d" && tool !== "text") {
                event.preventDefault();
                duplicateSelection();
                return;
            }
            if (mod && key.toLowerCase() === "g" && tool !== "text") {
                event.preventDefault();
                if (event.shiftKey) ungroupSelection();
                else groupSelection();
                return;
            }
            if (mod && key.toLowerCase() === "a" && (tool === "text" || tool === "select")) {
                if (!onCanvas) return;
                event.preventDefault();
                if (tool === "text") selectAllWords();
                else selectShapes(shapes.filter((shape) => !shape.hidden).map((shape) => shape.id));
                return;
            }
            if ((tool === "smart" || tool === "marquee") && (key === "Shift" || key === "Alt")) {
                // Held to add or cut out: the preview says which. Alt alone
                // would otherwise move focus to the window's menu.
                if (key === "Alt") event.preventDefault();
                setSmartKind(clickKind(event));
                return;
            }
            if (mod || event.altKey) return;

            if (key === " ") {
                if (!onCanvas) return;
                event.preventDefault();
                setSpaceHeld(true);
                return;
            }
            if (key.toLowerCase() === "z") {
                // Held, not pressed: the pointer's height then sets the zoom.
                // Not in the middle of dragging something, which it would leave stranded.
                if (!zoomHold.current && !dragRef.current) {
                    zoomHold.current = { anchor: null };
                    setZoomCursor("zoom-in");
                }
                return;
            }
            if (key === "Escape") {
                if (tool === "smart") {
                    // Drops the selection first, then stops.
                    if (smartStarted || smartRings.length > 0) clearSmart();
                    else setTool("select");
                } else if (tool === "marquee") {
                    if (marqueeBoxes.length > 0) clearMarquee();
                    else setTool("select");
                } else if (tool === "text") {
                    // Clears the selection first, then stops.
                    if (selectedWords.length > 0) selectWords([]);
                    else cancelReview();
                } else if (draftPoints.length > 0) setDraft({ tool, points: [] });
                else if (tool === "hole") setTool("select");
                else if (activeVertex) setVertex(null);
                else select(null);
                return;
            }
            if (key === "Enter") {
                if (!onCanvas || !(drawing || tool === "text" || tool === "smart" || tool === "marquee")) return;
                event.preventDefault();
                if (tool === "text") void traceText();
                else if (tool === "smart") makeSmartArea();
                else if (tool === "marquee") makeMarqueeArea();
                else finishDraft(closes);
                return;
            }
            if (key === "Backspace" || key === "Delete") {
                if (!onCanvas && !inLayers) return;
                event.preventDefault();
                if (tool === "text") deleteWords();
                // Delete cuts the selection out of the area under it; Backspace takes back a click.
                else if (tool === "smart" && key === "Delete") void cutSmartSelection();
                else if (tool === "smart") undoSmartClick();
                // The same for the marquee: Delete cuts, Backspace takes back a box.
                else if (tool === "marquee" && key === "Delete") void cutMarquee();
                else if (tool === "marquee") undoMarqueeBox();
                else if (draftPoints.length > 0) setDraft({ tool, points: draftPoints.slice(0, -1) });
                else if (tool === "select") deleteSelection();
                return;
            }
            if (key.toLowerCase() === "t") {
                if (tool === "text") cancelReview();
                else startText();
                return;
            }

            // A smaller or larger reading of a smart select click; by the
            // keys' place, as their characters differ between layouts.
            if (tool === "smart" && (event.code === "BracketLeft" || event.code === "BracketRight")) {
                pickSmart(event.code === "BracketLeft" ? -1 : 1);
                return;
            }

            if (key.toLowerCase() === "b") {
                // The background round the selected areas, as a new area.
                if (tool === "select") createBackground();
                return;
            }

            if (key.toLowerCase() === "c") {
                // Switches the selected point between smooth and a corner.
                if (tool === "select" && selected && activeVertex) toggleVertex(selected, activeVertex);
                return;
            }

            const shortcut = TOOL_KEYS[key.toLowerCase()];
            if (shortcut) {
                if (shortcut === "hole" && !hasHoleTarget) return;
                if (shortcut === "smart") {
                    if (!imagePath) return;
                    // Pressed again, it swaps between object select and the wand.
                    if (tool === "smart") {
                        setSmartMode(smartMode === "object" ? "colour" : "object");
                        return;
                    }
                }
                setTool(shortcut);
            } else if (key.toLowerCase() === "f") {
                setView(null);
            } else if (key === "+" || key === "=") {
                zoomBy(1.25);
            } else if (key === "-") {
                zoomBy(0.8);
            }
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.key === "Shift" || event.key === "Alt") setSmartKind(clickKind(event));
            if (event.key === " ") setSpaceHeld(false);
            else if (event.key === "z" || event.key === "Z") endZoomHold();
        };
        // Releasing space or Z in another window would otherwise leave them held.
        const onBlur = () => {
            setSpaceHeld(false);
            endZoomHold();
        };

        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", onBlur);
        };
    });

    const capture = (event: ReactPointerEvent<SVGSVGElement>) => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
        svgRef.current?.focus({ preventScroll: true });
        // With Z held the pointer is zooming; a click places and picks nothing.
        if (zoomHold.current) return;
        const point = toCard(event);
        const current = viewRef.current;
        if (!point || !current) return;

        if (event.button === 1 || (event.button === 0 && (tool === "pan" || spaceHeld))) {
            event.preventDefault();
            dragRef.current = {
                kind: "pan",
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                view: current,
            };
            capture(event);
            setIsPanning(true);
            return;
        }
        if (event.button !== 0) return;

        if (tool === "text") {
            if (reviewStatus !== "reviewing") return;
            const target = event.target instanceof Element ? event.target : null;
            const wordId = target?.getAttribute("data-word");
            const adding = event.shiftKey || event.ctrlKey || event.metaKey;
            if (wordId) {
                selectWords([wordId], adding ? "toggle" : "replace");
                return;
            }
            dragRef.current = {
                kind: "marquee",
                of: "words",
                pointerId: event.pointerId,
                startPoint: point,
                startX: event.clientX,
                startY: event.clientY,
                adding,
                moved: false,
            };
            capture(event);
            return;
        }

        if (tool === "marquee") {
            // Boxes go through the shapes, wherever they start.
            dragRef.current = {
                kind: "region",
                pointerId: event.pointerId,
                startPoint: point,
                startX: event.clientX,
                startY: event.clientY,
                click: clickKind(event),
                moved: false,
            };
            capture(event);
            return;
        }

        if (tool === "smart") {
            // Clicks go through the shapes to the image under them.
            dragRef.current = {
                kind: "smart",
                pointerId: event.pointerId,
                startPoint: point,
                startX: event.clientX,
                startY: event.clientY,
                click: clickKind(event),
                moved: false,
            };
            capture(event);
            return;
        }

        if (drawing) {
            if (draftPoints.length === 0 && performance.now() - finishedAt.current < 350) return;
            const near = (a: Point, b: Point, pixels: number) => distance(a, b) * current.scale <= pixels;
            if (draftPoints.length >= MIN_AREA_POINTS && near(point, draftPoints[0], CLOSE_RADIUS)) {
                finishDraft(true);
                return;
            }
            const last = draftPoints[draftPoints.length - 1];
            // The second press of a double-click lands on the point just placed.
            if (last && near(point, last, DRAG_THRESHOLD)) return;
            // As with a pen tool: a click places a corner, and dragging on
            // from it pulls out handles to curve the path through it.
            const points = [...draftPoints, makeVertex(roundPoint(point))];
            setDraft({ tool, points });
            dragRef.current = {
                kind: "place",
                pointerId: event.pointerId,
                tool,
                index: points.length - 1,
                startX: event.clientX,
                startY: event.clientY,
                moved: false,
            };
            capture(event);
            return;
        }

        if (tool !== "select") return;
        const target = event.target instanceof Element ? event.target : null;

        const handleAttribute = target?.getAttribute("data-handle");
        if (handleAttribute && selected) {
            const [ring, index, side] = handleAttribute.split(":");
            const ref = { ring: Number(ring), index: Number(index) };
            const owner = shapeRings(selected)[ref.ring]?.[ref.index];
            const end = owner ? handlePoint(owner, side as HandleSide) : null;
            if (end) {
                dragRef.current = {
                    kind: "handle",
                    pointerId: event.pointerId,
                    shapeId: selected.id,
                    ref,
                    side: side as HandleSide,
                    offset: { x: end.x - point.x, y: end.y - point.y },
                    startX: event.clientX,
                    startY: event.clientY,
                    moved: false,
                };
                capture(event);
                return;
            }
        }

        const vertexAttribute = target?.getAttribute("data-vertex");
        if (vertexAttribute && selected) {
            const [ring, index] = vertexAttribute.split(":").map(Number);
            const ref = { ring, index };
            const grabbed = shapeRings(selected)[ring]?.[index] ?? point;
            setVertex({ shapeId: selected.id, ref });
            if (event.altKey) {
                // As a pen tool's convert-point: drags new handles out of it.
                dragRef.current = {
                    kind: "pull",
                    pointerId: event.pointerId,
                    shapeId: selected.id,
                    ref,
                    startX: event.clientX,
                    startY: event.clientY,
                    moved: false,
                };
                capture(event);
                return;
            }
            dragRef.current = {
                kind: "vertex",
                pointerId: event.pointerId,
                shapeId: selected.id,
                ref,
                offset: { x: grabbed.x - point.x, y: grabbed.y - point.y },
                startX: event.clientX,
                startY: event.clientY,
                moved: false,
            };
            capture(event);
            return;
        }

        const shapeId = target?.getAttribute("data-shape");
        const shape = shapeId ? shapes.find((s) => s.id === shapeId) : undefined;
        const adding = event.shiftKey || event.ctrlKey || event.metaKey;
        if (shape) {
            if (adding) {
                // A click adds the shape or takes it away; a drag from it
                // boxes in more, rather than moving it.
                setVertex(null);
                dragRef.current = {
                    kind: "marquee",
                    of: "shapes",
                    pointerId: event.pointerId,
                    startPoint: point,
                    startX: event.clientX,
                    startY: event.clientY,
                    adding,
                    toggles: shape.id,
                    moved: false,
                };
                capture(event);
                return;
            }
            // Grabbing one of the selected shapes moves them all.
            const alreadySelected = chosen.has(shape.id);
            if (!alreadySelected) {
                setVertex(null);
                select(shape.id);
            }
            dragRef.current = {
                kind: "move",
                pointerId: event.pointerId,
                shapes: alreadySelected ? shapes.filter((s) => chosen.has(s.id)) : [shape],
                grabbed: shape.id,
                startPoint: point,
                startX: event.clientX,
                startY: event.clientY,
                moved: false,
            };
            capture(event);
            return;
        }

        // On nothing: drag out a box to select the shapes inside it, or click to clear.
        setVertex(null);
        dragRef.current = {
            kind: "marquee",
            of: "shapes",
            pointerId: event.pointerId,
            startPoint: point,
            startX: event.clientX,
            startY: event.clientY,
            adding,
            moved: false,
        };
        capture(event);
    };

    const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
        const hold = zoomHold.current;
        if (hold) zoomWithPointer(hold, event);
        const point = toCard(event);
        if (!point) return;
        pointerAt.current = point;
        if (drawing) setCursor(point);
        if (hold) return;

        const drag = dragRef.current;
        if (tool === "smart" && !drag && !spaceHeld) {
            // Shows what a click here would take.
            hoverSmart(point);
            setSmartKind(clickKind(event));
        }
        if (!drag || drag.pointerId !== event.pointerId) return;

        if (drag.kind === "pan") {
            updateView({
                ...drag.view,
                x: drag.view.x + event.clientX - drag.startX,
                y: drag.view.y + event.clientY - drag.startY,
            });
        } else if (drag.kind === "marquee") {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            setMarquee([drag.startPoint, point]);
        } else if (drag.kind === "region") {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            setMarquee([drag.startPoint, point]);
        } else if (drag.kind === "smart") {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= CLICK_SLOP) drag.moved = true;
        } else if (drag.kind === "place") {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            // Alt pulls out just the handle ahead, for a corner the path leaves curving.
            const to = roundPoint(point);
            setDraft((current) => (current.tool !== drag.tool
                ? current
                : {
                    ...current,
                    points: current.points.map((v, i) => (i === drag.index ? pullHandles(v, to, event.altKey) : v)),
                }));
        } else if (drag.kind === "handle") {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            // Alt breaks a smooth point's handles apart, to move this one on its own.
            const to = roundPoint({ x: point.x + drag.offset.x, y: point.y + drag.offset.y });
            preview((list) => list.map((shape) => (shape.id === drag.shapeId
                ? moveHandle(shape, drag.ref, drag.side, to, event.altKey)
                : shape)));
        } else if (drag.kind === "pull") {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            const to = roundPoint(point);
            preview((list) => list.map((shape) => (shape.id === drag.shapeId
                ? pullVertexHandles(shape, drag.ref, to)
                : shape)));
        } else if (drag.kind === "vertex") {
            // A click - or a double-click to switch the point - must not nudge it.
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            const to = roundPoint({ x: point.x + drag.offset.x, y: point.y + drag.offset.y });
            preview((list) => list.map((shape) => (shape.id === drag.shapeId ? moveVertex(shape, drag.ref, to) : shape)));
        } else {
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
                return;
            }
            drag.moved = true;
            const dx = point.x - drag.startPoint.x;
            const dy = point.y - drag.startPoint.y;
            // Always from the shapes as they were, so rounding never accumulates.
            const moved = new Map(drag.shapes.map((shape) => [shape.id, translateShape(shape, dx, dy)]));
            preview((list) => list.map((shape) => moved.get(shape.id) ?? shape));
        }
    };

    const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        if (drag.kind === "pan") {
            setIsPanning(false);
        } else if (drag.kind === "region") {
            setMarquee(null);
            const point = toCard(event);
            if (drag.moved && point) dragMarquee(drag.startPoint, point, drag.click);
            // A plain click drops the region, as in Photoshop.
            else if (drag.click === "new") clearMarquee();
        } else if (drag.kind === "smart") {
            if (drag.moved) {
                // Dragged away: no click.
            } else if (drag.click === "subtract" && !smartStarted) {
                // Nothing selected to cut from: cuts the object out of the area under it.
                void cutObjectAt(drag.startPoint);
            } else {
                clickSmart(drag.startPoint, drag.click);
            }
        } else if (drag.kind === "place") {
            // The draft is the canvas's own until it is finished.
        } else if (drag.kind === "marquee") {
            setMarquee(null);
            const point = toCard(event);
            const mode = drag.adding ? "add" : "replace";
            if (drag.of === "words") {
                if (drag.moved && point && reviewSize) {
                    selectWords(wordsInRect(words, reviewSize, bleed, drag.startPoint, point), mode);
                } else if (!drag.adding) {
                    // A click on nothing clears the selection.
                    selectWords([]);
                }
            } else if (drag.moved && point) {
                selectShapes(shapesInBox(shapes.filter((shape) => !shape.hidden), drag.startPoint, point), mode);
            } else if (drag.toggles) {
                selectShapes([drag.toggles], "toggle");
            } else if (!drag.adding) {
                select(null);
            }
        } else {
            endPreview();
            // A click without a drag on one of several selected shapes picks it out.
            if (drag.kind === "move" && !drag.moved && drag.shapes.length > 1) select(drag.grabbed);
        }
    };

    const handleDoubleClick = (event: ReactMouseEvent<SVGSVGElement>) => {
        if (zoomHold.current) return;
        const point = toCard(event);
        const current = viewRef.current;
        if (!point || !current) return;

        if (drawing) {
            finishDraft(closes);
            return;
        }
        if (tool !== "select" || !selected) return;

        const target = event.target instanceof Element ? event.target : null;
        const vertexAttribute = target?.getAttribute("data-vertex");
        if (vertexAttribute) {
            const [ring, index] = vertexAttribute.split(":").map(Number);
            const ref = { ring, index };
            toggleVertex(selected, ref);
            setVertex({ shapeId: selected.id, ref });
            return;
        }

        const hit = nearestSegment(selected, point);
        if (!hit || hit.distance * current.scale > INSERT_RADIUS) return;
        const ref = { ring: hit.ring, index: hit.index };
        const targetId = selected.id;
        // Split where it was clicked, the path keeping its shape.
        commit((list) => list.map((shape) => (shape.id === targetId ? splitSegment(shape, hit) : shape)));
        setVertex({ shapeId: targetId, ref });
    };

    const cursorStyle = zoomCursor ?? (isPanning
        ? "grabbing"
        : tool === "pan" || spaceHeld
          ? "grab"
          : drawing || tool === "smart" || tool === "marquee"
            ? "crosshair"
            : "default");

    const visibleShapes = shapes.filter((shape) => !shape.hidden);
    // Lines over areas: they are thin, and a line under an area could not be clicked.
    const orderedShapes = [
        ...visibleShapes.filter((shape) => shape.kind === "area"),
        ...visibleShapes.filter((shape) => shape.kind === "line"),
    ];

    return (
        <div ref={containerRef} className="absolute inset-0 overflow-hidden">
            {activeView && (
                <svg
                    ref={svgRef}
                    tabIndex={-1}
                    className="absolute inset-0 w-full h-full outline-none select-none touch-none"
                    style={{ cursor: cursorStyle }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    onPointerLeave={() => {
                        pointerAt.current = null;
                        setCursor(null);
                        if (tool === "smart") hoverSmart(null);
                    }}
                    onDoubleClick={handleDoubleClick}
                    onContextMenu={(event) => event.preventDefault()}
                >
                    <defs>
                        <clipPath id={CLIP_ID}>
                            <rect x={0} y={0} width={CARD_WIDTH} height={CARD_HEIGHT} rx={MTG_CORNER_RADIUS} />
                        </clipPath>
                        {layers.map((layer) => (
                            <Fragment key={layer.id}>
                                <clipPath id={`${ADJUST_ID}-clip-${layer.id}`}>
                                    <path d={layer.d} clipRule="evenodd" />
                                </clipPath>
                                {/* sRGB, as the exported image is worked out in. */}
                                <filter
                                    id={`${ADJUST_ID}-filter-${layer.id}`}
                                    filterUnits="userSpaceOnUse"
                                    x={layer.box.x}
                                    y={layer.box.y}
                                    width={layer.box.width}
                                    height={layer.box.height}
                                    colorInterpolationFilters="sRGB"
                                >
                                    <feColorMatrix type="matrix" values={layer.values} />
                                </filter>
                            </Fragment>
                        ))}
                    </defs>
                    <g transform={`translate(${activeView.x} ${activeView.y}) scale(${activeView.scale})`}>
                        <rect
                            x={0}
                            y={0}
                            width={CARD_WIDTH}
                            height={CARD_HEIGHT}
                            rx={MTG_CORNER_RADIUS}
                            fill="#ffffff"
                            fillOpacity={0.05}
                        />
                        {imageUrl && !imageFailed && (
                            <g opacity={dimArt ? 0.35 : 1}>
                                {/* The whole image, bleed and all, faintly; then the card at full strength. */}
                                <g opacity={0.3}>
                                    <Artwork url={imageUrl} bleed={bleed} layers={layers} onError={() => setFailedUrl(imageUrl)} />
                                </g>
                                <g clipPath={`url(#${CLIP_ID})`}>
                                    <Artwork url={imageUrl} bleed={bleed} layers={layers} />
                                </g>
                            </g>
                        )}
                        <rect
                            x={0}
                            y={0}
                            width={CARD_WIDTH}
                            height={CARD_HEIGHT}
                            rx={MTG_CORNER_RADIUS}
                            fill="none"
                            stroke="#ffffff"
                            strokeOpacity={0.5}
                            strokeWidth={1}
                            vectorEffect="non-scaling-stroke"
                            pointerEvents="none"
                        />

                        {orderedShapes.map((shape) => (
                            <ShapeView
                                key={shape.id}
                                shape={shape}
                                selected={chosen.has(shape.id)}
                                colour={colours.get(shape.id) ?? AREA_COLOURS[0]}
                                above={above.get(shape.id) ?? NOTHING_ABOVE}
                            />
                        ))}

                        {selected && !selected.hidden && tool !== "pan" && tool !== "text" && tool !== "smart" && tool !== "marquee" && (
                            <Handles shape={selected} scale={activeView.scale} activeVertex={activeVertex} />
                        )}

                        {tool === "marquee" && (
                            <g pointerEvents="none" data-testid="marquee-region">
                                <MarchingAnts rings={marqueeRings} />
                            </g>
                        )}
                        {(tool === "select" || tool === "marquee") && marquee && <SelectionBox corners={marquee} />}

                        {tool === "smart" && (
                            <SmartSelectionLayer
                                rings={smartRings}
                                pieces={smartPieces}
                                seeds={smartSeeds}
                                hover={smartPreview}
                                hoverKind={smartKind}
                                scale={activeView.scale}
                            />
                        )}

                        {tool === "text" && reviewSize && (
                            <TextWordsLayer
                                words={words}
                                size={reviewSize}
                                bleed={bleed}
                                selected={selectedWords}
                                marquee={marquee}
                            />
                        )}

                        {drawing && (
                            <DraftView
                                points={draftPoints}
                                cursor={cursor}
                                closes={closes}
                                canClose={draftPoints.length >= MIN_AREA_POINTS}
                                scale={activeView.scale}
                            />
                        )}
                    </g>
                </svg>
            )}

            <div className="absolute top-3 left-3 flex flex-col items-start gap-2">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-(--bg-surface) border border-(--border) backdrop-blur-md">
                    <ToolButton name="Select" keys="V" isActive={tool === "select"} onPress={() => setTool("select")}>
                        <MousePointer2 className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton name="Area" keys="A" isActive={tool === "area"} onPress={() => setTool("area")}>
                        <Pentagon className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton
                        name="Hole"
                        keys="O"
                        isActive={tool === "hole"}
                        isDisabled={!hasHoleTarget}
                        disabledNote="Select an area first"
                        onPress={() => setTool(tool === "hole" ? "select" : "hole")}
                    >
                        <Scissors className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton name="Line" keys="L" isActive={tool === "line"} onPress={() => setTool("line")}>
                        <PenLine className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton
                        name="Text"
                        keys="T"
                        isActive={tool === "text"}
                        isDisabled={!imagePath}
                        disabledNote="Choose the card's artwork first"
                        onPress={() => (tool === "text" ? cancelReview() : startText())}
                    >
                        <ScanText className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton
                        name="Smart select"
                        keys="W, again for the wand"
                        isActive={tool === "smart"}
                        isDisabled={!imagePath}
                        disabledNote="Choose the card's artwork first"
                        onPress={() => setTool(tool === "smart" ? "select" : "smart")}
                    >
                        <WandSparkles className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton
                        name="Marquee"
                        keys="M"
                        isActive={tool === "marquee"}
                        onPress={() => setTool(tool === "marquee" ? "select" : "marquee")}
                    >
                        <SquareDashed className="w-4 h-4" />
                    </ToolButton>
                    <ToolButton name="Pan" keys="H" isActive={tool === "pan"} onPress={() => setTool("pan")}>
                        <Hand className="w-4 h-4" />
                    </ToolButton>
                </div>
                {tool === "smart" && (
                    <SmartSelectBar
                        onMakeArea={makeSmartArea}
                        cutFrom={smartTargets.map((area) => area.name)}
                        onCut={() => void cutSmartSelection()}
                        onClose={() => setTool("select")}
                    />
                )}
                {tool === "marquee" && (
                    <MarqueeBar
                        cutFrom={marqueeTargets.map((area) => area.name)}
                        onMakeArea={makeMarqueeArea}
                        onCut={() => void cutMarquee()}
                        onClose={() => setTool("select")}
                    />
                )}
                {tool === "text" && (
                    <TextReviewBar
                        onTrace={() => void traceText()}
                        onRetry={startText}
                        onCancel={cancelReview}
                    />
                )}
            </div>

            <div className="absolute top-3 right-3 flex items-center gap-1 p-1 rounded-lg bg-(--bg-surface) border border-(--border) backdrop-blur-md">
                <IconButton
                    name="Undo"
                    keys="Ctrl+Z"
                    isDisabled={tool === "text" ? !canUndoWords : !canUndo}
                    onPress={tool === "text" ? undoWords : undo}
                >
                    <Undo2 className="w-4 h-4" />
                </IconButton>
                <IconButton
                    name="Redo"
                    keys="Ctrl+Shift+Z"
                    isDisabled={tool === "text" ? !canRedoWords : !canRedo}
                    onPress={tool === "text" ? redoWords : redo}
                >
                    <Redo2 className="w-4 h-4" />
                </IconButton>
                <IconButton name="Zoom out" keys="- or hold Z ↓" onPress={() => zoomBy(0.8)}>
                    <ZoomOut className="w-4 h-4" />
                </IconButton>
                <IconButton name="Zoom in" keys="+ or hold Z ↑" onPress={() => zoomBy(1.25)}>
                    <ZoomIn className="w-4 h-4" />
                </IconButton>
                <IconButton name="Fit" keys="F" onPress={() => setView(null)}>
                    <Maximize className="w-4 h-4" />
                </IconButton>
                {hiddenCount > 0 && (
                    <IconButton
                        name={`Show ${hiddenCount} hidden shape${hiddenCount === 1 ? "" : "s"}`}
                        onPress={() => commit((list) => list.map((shape) => {
                            if (!shape.hidden) return shape;
                            const shown = { ...shape };
                            delete shown.hidden;
                            return shown;
                        }))}
                    >
                        <Eye className="w-4 h-4" />
                    </IconButton>
                )}
                <IconButton name="Dim art" isActive={dimArt} onPress={() => setDimArt((dim) => !dim)}>
                    <Contrast className="w-4 h-4" />
                </IconButton>
            </div>

            {!image && (
                <div className="absolute inset-x-0 top-16 flex justify-center pointer-events-none">
                    <p className="text-sm px-3 py-1.5 rounded-lg bg-(--bg-surface) border border-(--border) opacity-80">
                        Choose the card's artwork in the sidebar to trace over it
                    </p>
                </div>
            )}
            {imageFailed && (
                <div className="absolute inset-x-0 top-16 flex justify-center pointer-events-none">
                    <p className="text-sm text-warning px-3 py-1.5 rounded-lg bg-(--bg-surface) border border-warning">
                        The card image could not be loaded
                    </p>
                </div>
            )}

        </div>
    );
}
