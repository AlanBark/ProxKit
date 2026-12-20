import { useMarqueeStore } from "../../stores/marqueeStore";
import { CUT_TARGETS_NOTE, SelectionActions } from "./SelectionParts";

/**
 * The marquee's own controls, under the tools while it is on: making the
 * boxed region an area, or cutting it out of the areas in `cutFrom`, by name.
 */
export function MarqueeBar({ cutFrom, onMakeArea, onCut, onClose }: {
    cutFrom: string[];
    onMakeArea: () => void;
    onCut: () => void;
    onClose: () => void;
}) {
    const hasSelection = useMarqueeStore((s) => s.rings.length > 0);
    const clear = useMarqueeStore((s) => s.clear);
    return (
        <div className="flex flex-col items-start gap-1 p-1 rounded-lg bg-(--bg-surface) border border-(--border) backdrop-blur-md max-w-2xl">
            <div role="toolbar" aria-label="Marquee" className="flex flex-wrap items-center gap-1">
                <SelectionActions
                    hasSelection={hasSelection}
                    onMakeArea={onMakeArea}
                    cutFrom={cutFrom}
                    cutNote={`Takes the boxed part out of ${CUT_TARGETS_NOTE}.`}
                    onCut={onCut}
                    onClear={clear}
                    onClose={onClose}
                />
            </div>
            <p className="px-2 pb-1 text-xs opacity-60">
                Drag a box over the part you want. Shift-drag adds a box, Alt-drag takes one away, Backspace takes back the last. Delete
                cuts it out of the area under it; Enter makes it an area.
            </p>
        </div>
    );
}
