import { memo } from "react";
import { Button, NumberInput, Spinner, Tooltip } from "@heroui/react";
import { Trash2 } from "lucide-react";
import {
    MAX_DEVIATION, MAX_PEN_WIDTH, MIN_DEVIATION, MIN_PEN_WIDTH, useTextReviewStore,
} from "../../stores/textReviewStore";
import { imageToCard, type ImageSize, type TextWord } from "../../utils/cardArt/cardText";
import type { Point } from "../../utils/cardArt/types";
import { Tip } from "./Tip";

/** Found text, and the box dragged to select it. */
const WORD_COLOUR = "#fb923c";

/**
 * The text found on the card - mostly whole lines - drawn as boxes, in card
 * mm. Each box carries `data-word` for the canvas to tell which was clicked.
 */
export const TextWordsLayer = memo(function TextWordsLayer({ words, size, bleed, selected, marquee }: {
    words: TextWord[];
    size: ImageSize;
    bleed: number;
    selected: string[];
    /** Opposite corners of the box being dragged out, if one is. */
    marquee: [Point, Point] | null;
}) {
    const chosen = new Set(selected);
    return (
        <g>
            {words.map((word) => {
                const isSelected = chosen.has(word.id);
                const points = word.corners
                    .map((corner) => imageToCard(corner, size, bleed))
                    .map((p) => `${p.x},${p.y}`)
                    .join(" ");
                return (
                    <polygon
                        key={word.id}
                        data-word={word.id}
                        points={points}
                        fill={WORD_COLOUR}
                        fillOpacity={isSelected ? 0.4 : 0.08}
                        stroke={WORD_COLOUR}
                        strokeWidth={isSelected ? 2 : 1}
                        vectorEffect="non-scaling-stroke"
                        style={{ cursor: "pointer" }}
                    />
                );
            })}
            {marquee && (
                <rect
                    x={Math.min(marquee[0].x, marquee[1].x)}
                    y={Math.min(marquee[0].y, marquee[1].y)}
                    width={Math.abs(marquee[1].x - marquee[0].x)}
                    height={Math.abs(marquee[1].y - marquee[0].y)}
                    fill={WORD_COLOUR}
                    fillOpacity={0.1}
                    stroke={WORD_COLOUR}
                    strokeWidth={1}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                />
            )}
        </g>
    );
});

function plural(count: number, one: string): string {
    return `${count} ${one}${count === 1 ? "" : "s"}`;
}

/**
 * The text tool's own controls, under the tools while it is on: delete the
 * selected lines, trace the rest, or stop.
 */
export function TextReviewBar({ onTrace, onRetry, onCancel }: {
    onTrace: () => void;
    onRetry: () => void;
    onCancel: () => void;
}) {
    const status = useTextReviewStore((s) => s.status);
    const count = useTextReviewStore((s) => s.words.length);
    const selectedCount = useTextReviewStore((s) => s.selected.length);
    const error = useTextReviewStore((s) => s.error);
    const deleteSelected = useTextReviewStore((s) => s.deleteSelected);
    const penWidth = useTextReviewStore((s) => s.penWidth);
    const setPenWidth = useTextReviewStore((s) => s.setPenWidth);
    const deviation = useTextReviewStore((s) => s.deviation);
    const setDeviation = useTextReviewStore((s) => s.setDeviation);

    if (!status) return null;
    const cancel = (
        <Tooltip content={<Tip name="Cancel" keys="Esc" />} placement="bottom" delay={400}>
            <Button size="sm" radius="sm" variant="light" onPress={onCancel}>
                Cancel
            </Button>
        </Tooltip>
    );

    return (
        <div className="flex flex-col items-start gap-1 p-1 rounded-lg bg-(--bg-surface) border border-(--border) backdrop-blur-md max-w-xl">
            <div role="toolbar" aria-label="Text" className="flex items-center gap-1">
                {status === "finding" && (
                    <span className="flex items-center gap-2 px-2 text-sm">
                        <Spinner size="sm" />
                        Finding text
                    </span>
                )}
                {status === "failed" && (
                    <Button size="sm" radius="sm" variant="flat" onPress={onRetry}>
                        Try again
                    </Button>
                )}
                {(status === "reviewing" || status === "tracing") && (
                    <>
                        <Tooltip content={<Tip name="Delete" keys="Del" />} placement="bottom" delay={400}>
                            <span className="flex">
                                <Button
                                    isIconOnly
                                    size="sm"
                                    radius="sm"
                                    variant="flat"
                                    aria-label={`Delete ${plural(selectedCount, "selected line")}`}
                                    isDisabled={selectedCount === 0 || status === "tracing"}
                                    onPress={deleteSelected}
                                >
                                    <Trash2 className="w-4 h-4" />
                                </Button>
                            </span>
                        </Tooltip>
                        <Tooltip
                            content={<Tip name="Pen width" note="Your pen's line. Strokes stop where its ink would run past a letter's end." />}
                            placement="bottom"
                            delay={400}
                        >
                            <NumberInput
                                aria-label="Pen width"
                                value={penWidth}
                                onValueChange={(value) => {
                                    if (Number.isFinite(value)) setPenWidth(value);
                                }}
                                minValue={MIN_PEN_WIDTH}
                                maxValue={MAX_PEN_WIDTH}
                                step={0.05}
                                size="sm"
                                variant="flat"
                                radius="sm"
                                className="w-28"
                                isDisabled={status === "tracing"}
                                startContent={<span className="text-default-500 text-xs pointer-events-none shrink-0">Pen</span>}
                                endContent={<span className="text-default-400 text-xs pointer-events-none shrink-0">mm</span>}
                            />
                        </Tooltip>
                        <Tooltip
                            content={
                                <Tip
                                    name="Deviation"
                                    note="How far a traced line may stray from the letter's centre line. Larger gives fewer points and smoother curves."
                                />
                            }
                            placement="bottom"
                            delay={400}
                        >
                            <NumberInput
                                aria-label="Deviation"
                                value={deviation}
                                onValueChange={(value) => {
                                    if (Number.isFinite(value)) setDeviation(value);
                                }}
                                minValue={MIN_DEVIATION}
                                maxValue={MAX_DEVIATION}
                                step={0.01}
                                formatOptions={{ maximumFractionDigits: 3 }}
                                size="sm"
                                variant="flat"
                                radius="sm"
                                className="w-28"
                                isDisabled={status === "tracing"}
                                startContent={<span className="text-default-500 text-xs pointer-events-none shrink-0">±</span>}
                                endContent={<span className="text-default-400 text-xs pointer-events-none shrink-0">mm</span>}
                            />
                        </Tooltip>
                        <Tooltip content={<Tip name="Trace" keys="Enter" />} placement="bottom" delay={400}>
                            <span className="flex">
                                <Button
                                    size="sm"
                                    radius="sm"
                                    color="primary"
                                    isDisabled={count === 0}
                                    isLoading={status === "tracing"}
                                    onPress={onTrace}
                                >
                                    {count === 0 ? "Nothing left" : `Trace ${plural(count, "line")}`}
                                </Button>
                            </span>
                        </Tooltip>
                    </>
                )}
                {cancel}
            </div>
            {error && <p role="alert" className="px-2 pb-1 text-xs text-warning">{error}</p>}
        </div>
    );
}
