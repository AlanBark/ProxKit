import { Button, Tooltip } from "@heroui/react";
import { Scissors } from "lucide-react";
import { curveData } from "../../utils/cardArt/geometry";
import type { Vertex } from "../../utils/cardArt/types";
import { Tip } from "./Tip";

/**
 * What smart select and the marquee share: a region of the card drawn as
 * marching ants, and the buttons that use it - make it an area, or cut it out
 * of the areas under it.
 */

/** A region's edges as marching ants, its inside faintly lit. Nothing for no rings. */
export function MarchingAnts({ rings }: { rings: Vertex[][] }) {
    const d = rings.map((ring) => curveData(ring, true)).join("");
    if (!d) return null;
    return (
        <>
            <path d={d} fill="#ffffff" fillOpacity={0.18} fillRule="evenodd" stroke="#000000" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <path d={d} fill="none" stroke="#ffffff" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke">
                <animate attributeName="stroke-dashoffset" from="0" to="8" dur="0.8s" repeatCount="indefinite" />
            </path>
        </>
    );
}

/** What the cut button says it cuts: the area by name, or how many. */
function cutLabel(areas: string[]): string {
    if (areas.length === 1) return `Cut from ${areas[0]}`;
    return areas.length > 1 ? `Cut from ${areas.length} areas` : "Cut from area";
}

/**
 * Make area (Enter), Cut from area (Delete) and Clear or Done (Esc), for a
 * region. `cutFrom` names the areas a cut would take it out of; `cutNote`
 * says how the cut is made.
 */
export function SelectionActions({ hasSelection, onMakeArea, cutFrom, cutNote, onCut, onClear, onClose }: {
    hasSelection: boolean;
    onMakeArea: () => void;
    cutFrom: string[];
    cutNote: string;
    onCut: () => void;
    onClear: () => void;
    onClose: () => void;
}) {
    return (
        <>
            <Tooltip content={<Tip name="Make area" keys="Enter" />} placement="bottom" delay={400}>
                <span className="flex">
                    <Button size="sm" radius="sm" color="primary" isDisabled={!hasSelection} onPress={onMakeArea}>
                        Make area
                    </Button>
                </span>
            </Tooltip>
            <Tooltip content={<Tip name="Cut from area" keys="Delete" note={cutNote} />} placement="bottom" delay={400}>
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
                <Button size="sm" radius="sm" variant="light" onPress={hasSelection ? onClear : onClose}>
                    {hasSelection ? "Clear" : "Done"}
                </Button>
            </Tooltip>
        </>
    );
}

/** Which areas a cut takes the region out of. */
export const CUT_TARGETS_NOTE = "the selected area - or, if it is not over a selected area, the area on top under it";
