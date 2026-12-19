import { memo } from "react";
import { Button, NumberInput, Progress, Spinner, Switch, Tooltip } from "@heroui/react";
import { Download, Minus, Plus, Scissors } from "lucide-react";
import {
    MAX_SELECT_DEVIATION, MAX_TOLERANCE, MIN_SELECT_DEVIATION, shownHover, useSmartSelectStore, type ClickKind, type HoverPreview,
} from "../../stores/smartSelectStore";
import { curveData } from "../../utils/cardArt/geometry";
import { OBJECT_MODELS, type ObjectModel, type ObjectPieceOnCard, type WandClickOnCard } from "../../utils/cardArt/smartSelect";
import type { Vertex } from "../../utils/cardArt/types";
import { Tip } from "./Tip";

/** Clicks on the object, or adding to the selection; and off it, or taking away. */
const ON_COLOUR = "#4ade80";
const OFF_COLOUR = "#f87171";
/** Screen pixels. */
const CLICK_RADIUS = 4;

/** The preview's colour for what a click would do: start again, add, or cut out. */
const KIND_COLOURS: Record<ClickKind, string> = { new: "#38bdf8", add: ON_COLOUR, subtract: OFF_COLOUR };

/**
 * The selection being made, drawn over the card in card mm: its edges as
 * marching ants, its inside faintly lit, and where each piece was clicked.
 * Over it, what a click under the pointer would take, in the colour of what
 * the click would do.
 */
export const SmartSelectionLayer = memo(function SmartSelectionLayer({ rings, pieces, seeds, hover, hoverKind, scale }: {
    rings: Vertex[][];
    pieces: ObjectPieceOnCard[];
    seeds: WandClickOnCard[];
    hover: HoverPreview | null;
    hoverKind: ClickKind;
    /** Screen pixels per mm, to keep the click marks one size. */
    scale: number;
}) {
    const d = rings.map((ring) => curveData(ring, true)).join("");
    const preview = hover ? hover.rings.map((ring) => curveData(ring, true)).join("") : "";
    const r = CLICK_RADIUS / scale;
    const clicks = [
        ...pieces.map((piece) => ({ point: piece.point, on: !piece.subtract })),
        ...seeds.map((seed) => ({ point: seed.point, on: !seed.subtract })),
    ];
    return (
        <g pointerEvents="none" data-testid="smart-selection">
            {d && (
                <>
                    <path d={d} fill="#ffffff" fillOpacity={0.18} fillRule="evenodd" stroke="#000000" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    <path d={d} fill="none" stroke="#ffffff" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke">
                        <animate attributeName="stroke-dashoffset" from="0" to="8" dur="0.8s" repeatCount="indefinite" />
                    </path>
                </>
            )}
            {preview && (
                <path
                    data-testid="smart-preview"
                    d={preview}
                    fill={KIND_COLOURS[hoverKind]}
                    fillOpacity={0.15}
                    fillRule="evenodd"
                    stroke={KIND_COLOURS[hoverKind]}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                />
            )}
            {clicks.map((click, i) => (
                <circle
                    key={i}
                    cx={click.point.x}
                    cy={click.point.y}
                    r={r}
                    fill={click.on ? ON_COLOUR : OFF_COLOUR}
                    stroke="#000000"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                />
            ))}
        </g>
    );
});

function percent(fraction: number): string {
    return `${Math.round(fraction * 100)}%`;
}

/** What the cut button says it cuts: the area by name, or how many. */
function cutLabel(areas: string[]): string {
    if (areas.length === 1) return `Cut from ${areas[0]}`;
    return areas.length > 1 ? `Cut from ${areas.length} areas` : "Cut from area";
}

/**
 * Smart select's own controls, under the tools while it is on: object select
 * or the magic wand, their settings, and making the selection an area - or
 * cutting it out of the areas in `cutFrom`, by name.
 */
export function SmartSelectBar({ onMakeArea, cutFrom, onCut, onClose }: {
    onMakeArea: () => void;
    cutFrom: string[];
    onCut: () => void;
    onClose: () => void;
}) {
    const mode = useSmartSelectStore((s) => s.mode);
    const objectModel = useSmartSelectStore((s) => s.objectModel);
    const model = useSmartSelectStore((s) => s.model);
    const onGpu = useSmartSelectStore((s) => s.onGpu);
    const downloaded = useSmartSelectStore((s) => s.downloaded);
    const preparing = useSmartSelectStore((s) => s.preparing);
    const busy = useSmartSelectStore((s) => s.busy);
    const error = useSmartSelectStore((s) => s.error);
    // The preview shown, if any: what the size controls then work on.
    const hover = useSmartSelectStore(shownHover);
    const lastCandidates = useSmartSelectStore((s) => s.candidates);
    const lastChosen = useSmartSelectStore((s) => s.chosen);
    const size = useSmartSelectStore((s) => s.size);
    const autoSize = useSmartSelectStore((s) => s.autoSize);
    const hasSelection = useSmartSelectStore((s) => s.rings.length > 0);
    const tolerance = useSmartSelectStore((s) => s.tolerance);
    const contiguous = useSmartSelectStore((s) => s.contiguous);
    const deviation = useSmartSelectStore((s) => s.deviation);
    const fillHoles = useSmartSelectStore((s) => s.fillHoles);
    const setMode = useSmartSelectStore((s) => s.setMode);
    const setObjectModel = useSmartSelectStore((s) => s.setObjectModel);
    const downloadModel = useSmartSelectStore((s) => s.downloadModel);
    const pick = useSmartSelectStore((s) => s.pick);
    const clear = useSmartSelectStore((s) => s.clear);
    const setTolerance = useSmartSelectStore((s) => s.setTolerance);
    const setContiguous = useSmartSelectStore((s) => s.setContiguous);
    const setDeviation = useSmartSelectStore((s) => s.setDeviation);
    const setFillHoles = useSmartSelectStore((s) => s.setFillHoles);

    const objectReady = model === "ready";
    // The size of what is pointed at, or else of the last piece clicked.
    const candidates = hover ? hover.candidates : lastCandidates;
    const chosen = hover ? hover.chosen : lastChosen;
    const working = busy || (mode === "object" && preparing);
    const about = OBJECT_MODELS[objectModel];
    const hint = mode === "object"
        ? "Point at an object to see what a click takes, then click. Shift adds, Alt cuts out; [ and ] change the size. Enter makes an area; Delete cuts it out of the area under it."
        : "Point at a colour to see what a click takes, then click. Shift adds, Alt cuts out. Enter makes an area; Delete cuts it out of the area under it.";
    // SAM 2.1 without a graphics card reads each card in seconds, not a third of one.
    const slow = mode === "object" && objectModel === "sam21Large" && onGpu === false;

    return (
        <div className="flex flex-col items-start gap-1 p-1 rounded-lg bg-(--bg-surface) border border-(--border) backdrop-blur-md max-w-2xl">
            <div role="toolbar" aria-label="Smart select" className="flex flex-wrap items-center gap-1">
                <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Select by">
                    {(["object", "colour"] as const).map((option) => (
                        <Button
                            key={option}
                            size="sm"
                            radius="sm"
                            role="radio"
                            aria-checked={mode === option}
                            variant={mode === option ? "solid" : "flat"}
                            color={mode === option ? "primary" : "default"}
                            onPress={() => setMode(option)}
                        >
                            {option === "object" ? "Object" : "Magic wand"}
                        </Button>
                    ))}
                </div>

                {mode === "object" && (
                    <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Model">
                        {(Object.keys(OBJECT_MODELS) as ObjectModel[]).map((option) => (
                            <Tooltip
                                key={option}
                                content={<Tip name={OBJECT_MODELS[option].name} note={OBJECT_MODELS[option].note} />}
                                placement="bottom"
                                delay={400}
                            >
                                <Button
                                    size="sm"
                                    radius="sm"
                                    role="radio"
                                    aria-checked={objectModel === option}
                                    variant={objectModel === option ? "flat" : "light"}
                                    color={objectModel === option ? "primary" : "default"}
                                    onPress={() => setObjectModel(option)}
                                >
                                    {OBJECT_MODELS[option].label}
                                </Button>
                            </Tooltip>
                        ))}
                    </div>
                )}

                {mode === "object" && model === "missing" && (
                    <Tooltip
                        content={<Tip name="Download" note={`Object select finds things with ${about.name}, a ${about.mb} MB model downloaded once and kept.`} />}
                        placement="bottom"
                        delay={400}
                    >
                        <Button size="sm" radius="sm" color="primary" variant="flat" startContent={<Download className="w-4 h-4" />} onPress={() => void downloadModel()}>
                            Download {about.name} ({about.mb} MB)
                        </Button>
                    </Tooltip>
                )}
                {mode === "object" && model === "downloading" && (
                    <span className="flex items-center gap-2 px-2 text-sm">
                        <Progress aria-label="Downloading the model" size="sm" value={downloaded * 100} className="w-28" />
                        {percent(downloaded)}
                    </span>
                )}
                {mode === "object" && objectReady && (
                    <>
                        <Tooltip content={<Tip name="Smaller" keys="[" note="A smaller part of what is pointed at" />} placement="bottom" delay={400}>
                            <span className="flex">
                                <Button isIconOnly size="sm" radius="sm" variant="flat" aria-label="Smaller" isDisabled={candidates < 2 || chosen === 0} onPress={() => pick(-1)}>
                                    <Minus className="w-4 h-4" />
                                </Button>
                            </span>
                        </Tooltip>
                        <Tooltip
                            content={<Tip name="Size" note={size === null ? "The size the model rates best for what is pointed at" : "Kept for what is pointed at next. Click for the size the model rates best."} />}
                            placement="bottom"
                            delay={400}
                        >
                            <button
                                type="button"
                                className={`text-xs tabular-nums w-16 text-center rounded px-1 ${size === null ? "opacity-70 cursor-default" : "text-primary cursor-pointer hover:underline"}`}
                                aria-label="Size"
                                onClick={autoSize}
                            >
                                {candidates > 1 ? `${chosen + 1} of ${candidates}` : "-"}
                                {size === null ? " auto" : ""}
                            </button>
                        </Tooltip>
                        <Tooltip content={<Tip name="Larger" keys="]" note="More of what is pointed at" />} placement="bottom" delay={400}>
                            <span className="flex">
                                <Button isIconOnly size="sm" radius="sm" variant="flat" aria-label="Larger" isDisabled={candidates < 2 || chosen >= candidates - 1} onPress={() => pick(1)}>
                                    <Plus className="w-4 h-4" />
                                </Button>
                            </span>
                        </Tooltip>
                    </>
                )}

                {mode === "colour" && (
                    <>
                        <Tooltip content={<Tip name="Tolerance" note="How far from the clicked colour, out of 255, still counts as it." />} placement="bottom" delay={400}>
                            <NumberInput
                                aria-label="Tolerance"
                                value={tolerance}
                                onValueChange={(value) => {
                                    if (Number.isFinite(value)) setTolerance(value);
                                }}
                                minValue={0}
                                maxValue={MAX_TOLERANCE}
                                step={1}
                                size="sm"
                                variant="flat"
                                radius="sm"
                                className="w-32"
                                startContent={<span className="text-default-500 text-xs pointer-events-none shrink-0">Tolerance</span>}
                            />
                        </Tooltip>
                        <Tooltip content={<Tip name="Touching only" note="Off: the colour anywhere on the card." />} placement="bottom" delay={400}>
                            <span className="flex px-1">
                                <Switch size="sm" isSelected={contiguous} onValueChange={setContiguous}>
                                    <span className="text-xs">Touching</span>
                                </Switch>
                            </span>
                        </Tooltip>
                    </>
                )}

                <Tooltip
                    content={<Tip name="Deviation" note="How far the area's edge may stray from what was selected. Larger gives fewer points and smoother curves." />}
                    placement="bottom"
                    delay={400}
                >
                    <NumberInput
                        aria-label="Deviation"
                        value={deviation}
                        onValueChange={(value) => {
                            if (Number.isFinite(value)) setDeviation(value);
                        }}
                        minValue={MIN_SELECT_DEVIATION}
                        maxValue={MAX_SELECT_DEVIATION}
                        step={0.05}
                        formatOptions={{ maximumFractionDigits: 3 }}
                        size="sm"
                        variant="flat"
                        radius="sm"
                        className="w-28"
                        startContent={<span className="text-default-500 text-xs pointer-events-none shrink-0">±</span>}
                        endContent={<span className="text-default-400 text-xs pointer-events-none shrink-0">mm</span>}
                    />
                </Tooltip>
                <Tooltip content={<Tip name="Fill holes" note="Leaves out the holes in the selection - the letters in a text box." />} placement="bottom" delay={400}>
                    <span className="flex px-1">
                        <Switch size="sm" isSelected={fillHoles} onValueChange={setFillHoles}>
                            <span className="text-xs">Fill holes</span>
                        </Switch>
                    </span>
                </Tooltip>

                {working && <Spinner size="sm" className="px-1" aria-label="Working" />}
                <Tooltip content={<Tip name="Make area" keys="Enter" />} placement="bottom" delay={400}>
                    <span className="flex">
                        <Button size="sm" radius="sm" color="primary" isDisabled={!hasSelection} onPress={onMakeArea}>
                            Make area
                        </Button>
                    </span>
                </Tooltip>
                <Tooltip
                    content={
                        <Tip
                            name="Cut from area"
                            keys="Delete"
                            note="Takes the selection out of the selected area - or, if it is not over a selected area, the area on top under it. It cuts a little past the selection, so no thin strip is left where both follow one edge."
                        />
                    }
                    placement="bottom"
                    delay={400}
                >
                    <span className="flex">
                        <Button
                            size="sm"
                            radius="sm"
                            color="danger"
                            variant="flat"
                            isDisabled={!hasSelection || cutFrom.length === 0}
                            onPress={onCut}
                            startContent={<Scissors className="w-4 h-4 shrink-0" />}
                        >
                            <span className="truncate max-w-40">{cutLabel(cutFrom)}</span>
                        </Button>
                    </span>
                </Tooltip>
                <Tooltip content={<Tip name={hasSelection ? "Clear" : "Done"} keys="Esc" />} placement="bottom" delay={400}>
                    <Button size="sm" radius="sm" variant="light" onPress={hasSelection ? clear : onClose}>
                        {hasSelection ? "Clear" : "Done"}
                    </Button>
                </Tooltip>
            </div>
            <p className="px-2 pb-1 text-xs opacity-60">
                {mode === "object" && objectReady && preparing ? "Reading the card. Clicks work once it has." : hint}
            </p>
            {slow && (
                <p className="px-2 pb-1 text-xs text-warning">
                    SAM 2.1 is running on the processor - no graphics card it can use was found - so each card takes several seconds to read.
                </p>
            )}
            {error && <p role="alert" className="px-2 pb-1 text-xs text-warning">{error}</p>}
        </div>
    );
}
