import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { Button, Tooltip } from "@heroui/react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, CopyPlus, Eye, EyeOff, Group, PenLine, Ungroup } from "lucide-react";
import { useCardArtStore } from "../../stores/cardArtStore";
import {
    canCombine, combineSelection, duplicateSelection, groupSelection, stepSelection, ungroupSelection,
} from "../../stores/layerCommands";
import type { CurveBoolean } from "../../utils/cardArt/curveBooleans";
import { textStyles } from "../../theme/classNames";
import { layerRange, layerSections, toggleHidden, type LayerItem, type LayerSection } from "../../utils/cardArt/layers";
import { LINE_COLOUR, areaColours } from "../../utils/cardArt/shapes";
import type { Shape } from "../../utils/cardArt/types";
import { Tip } from "./Tip";

/**
 * The layers list: every shape, lines then areas, top of the stack first,
 * with an eye to hide or show each one, each group, and all the lines or all
 * the areas at once. Clicking selects, Ctrl-click adds or takes away,
 * Shift-click takes in everything between; double-clicking a name renames it.
 * Above it, what can be done with the shapes selected: combining areas,
 * duplicating, moving a step up or down, grouping.
 *
 * Marked for the canvas's keys, so Delete and copy and paste work on the
 * selected shapes while the list has focus.
 */
export function LayersPanel() {
    const shapes = useCardArtStore((state) => state.shapes);
    const selectedIds = useCardArtStore((state) => state.selectedIds);
    const commit = useCardArtStore((state) => state.commit);
    const selectShapes = useCardArtStore((state) => state.selectShapes);

    const sections = useMemo(() => layerSections(shapes), [shapes]);
    const colours = useMemo(() => areaColours(shapes), [shapes]);
    const chosen = useMemo(() => new Set(selectedIds), [selectedIds]);
    // Groups are listed folded: traced text makes one with a line a stroke.
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    // The last row clicked, for Shift-clicks to run from.
    const anchor = useRef<string | null>(null);

    const toggle = (ids: string[]) => {
        const these = new Set(ids);
        commit((list) => toggleHidden(list, these));
    };

    const pick = (ids: string[], event: ReactMouseEvent) => {
        if (ids.length === 0) return;
        if (event.shiftKey && anchor.current) {
            selectShapes(layerRange(sections, anchor.current, ids[ids.length - 1]), event.ctrlKey || event.metaKey ? "add" : "replace");
            return;
        }
        anchor.current = ids[0];
        if (event.ctrlKey || event.metaKey) {
            // A group goes in or out as one.
            const all = ids.every((id) => chosen.has(id));
            selectShapes(all ? ids : ids.filter((id) => !chosen.has(id)), "toggle");
        } else {
            selectShapes(ids);
        }
    };

    const rename = (ids: string[], name: string, group: boolean) => {
        const these = new Set(ids);
        commit((list) => list.map((shape) => {
            if (!these.has(shape.id)) return shape;
            return group ? { ...shape, group: name } : { ...shape, name };
        }));
    };

    const flip = (name: string) => setOpen((current) => {
        const next = new Set(current);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
    });

    if (shapes.length === 0) {
        return <p className="text-xs opacity-60">Shapes you draw, trace or select are listed here, to hide, show and pick out.</p>;
    }

    return (
        <div className="flex flex-col gap-2" data-canvas-keys aria-label="Layers">
            <LayerTools />
            {sections.filter((section) => section.shapes.length > 0).map((section) => (
                <Section
                    key={section.kind}
                    section={section}
                    colours={colours}
                    chosen={chosen}
                    open={open}
                    onToggle={toggle}
                    onPick={pick}
                    onRename={rename}
                    onFlip={flip}
                />
            ))}
        </div>
    );
}

interface RowActions {
    chosen: Set<string>;
    onToggle: (ids: string[]) => void;
    onPick: (ids: string[], event: ReactMouseEvent) => void;
    onRename: (ids: string[], name: string, group: boolean) => void;
}

function Section({ section, colours, open, onFlip, ...actions }: RowActions & {
    section: LayerSection;
    colours: Map<string, string>;
    open: Set<string>;
    onFlip: (name: string) => void;
}) {
    const title = section.kind === "line" ? "Lines" : "Areas";
    const ids = section.shapes.map((shape) => shape.id);
    const allHidden = section.shapes.every((shape) => shape.hidden);
    return (
        <div className="flex flex-col" role="group" aria-label={title}>
            <div className="flex items-center gap-1 px-1 pb-1 border-b border-(--border)">
                <EyeButton hidden={allHidden} name={`all ${title.toLowerCase()}`} onPress={() => actions.onToggle(ids)} />
                <span className={`text-xs font-semibold uppercase tracking-wide ${textStyles.secondary}`}>{title}</span>
                <span className="ml-auto text-xs opacity-60">{section.shapes.length}</span>
            </div>
            <ul className="flex flex-col max-h-72 overflow-y-auto py-0.5">
                {section.items.map((item) => item.kind === "shape" ? (
                    <ShapeRow key={item.shape.id} shape={item.shape} colour={swatch(item.shape, colours)} depth={0} {...actions} />
                ) : (
                    <GroupRows
                        key={`group:${item.name}`}
                        item={item}
                        colours={colours}
                        isOpen={open.has(item.name)}
                        onFlip={() => onFlip(item.name)}
                        {...actions}
                    />
                ))}
            </ul>
        </div>
    );
}

function swatch(shape: Shape, colours: Map<string, string>): string {
    return shape.kind === "area" ? colours.get(shape.id) ?? LINE_COLOUR : LINE_COLOUR;
}

function EyeButton({ hidden, name, onPress }: { hidden: boolean; name: string; onPress: () => void }) {
    return (
        <button
            type="button"
            className="p-1 rounded opacity-70 hover:opacity-100 hover:bg-default-100 shrink-0 cursor-pointer"
            aria-label={hidden ? `Show ${name}` : `Hide ${name}`}
            aria-pressed={!hidden}
            onClick={onPress}
        >
            {hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>
    );
}

/** A name to click to select, or double-click to rename in place. */
function NameButton({ name, onPick, onRename }: {
    name: string;
    onPick: (event: ReactMouseEvent) => void;
    onRename: (name: string) => void;
}) {
    const [editing, setEditing] = useState(false);
    if (editing) {
        const finish = (value: string | null) => {
            setEditing(false);
            const trimmed = value?.trim();
            if (trimmed && trimmed !== name) onRename(trimmed);
        };
        return (
            <input
                autoFocus
                defaultValue={name}
                aria-label={`Rename ${name}`}
                className="flex-1 min-w-0 text-sm px-1 rounded bg-default-100 outline-none"
                onBlur={(event) => finish(event.currentTarget.value)}
                onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (event.key === "Enter") finish(event.currentTarget.value);
                    else if (event.key === "Escape") finish(null);
                }}
            />
        );
    }
    return (
        <button
            type="button"
            className={`flex-1 min-w-0 text-left text-sm truncate cursor-pointer ${textStyles.primary}`}
            onClick={onPick}
            onDoubleClick={() => setEditing(true)}
            title="Click to select, double-click to rename"
        >
            {name}
        </button>
    );
}

function rowStyle(selected: boolean, hidden: boolean): string {
    return `flex items-center gap-1 rounded pr-1 ${selected ? "bg-primary/20" : "hover:bg-default-100"} ${hidden ? "opacity-50" : ""}`;
}

const ShapeRow = memo(function ShapeRow({ shape, colour, depth, chosen, onToggle, onPick, onRename }: RowActions & {
    shape: Shape;
    colour: string;
    depth: number;
}) {
    const selected = chosen.has(shape.id);
    return (
        <li className={rowStyle(selected, !!shape.hidden)} style={{ paddingLeft: depth * 16 }} aria-selected={selected} data-layer={shape.id}>
            <EyeButton hidden={!!shape.hidden} name={shape.name} onPress={() => onToggle([shape.id])} />
            {shape.kind === "area" ? (
                <span className="w-3 h-3 rounded-sm shrink-0 border border-black/20" style={{ backgroundColor: colour }} />
            ) : (
                <PenLine className="w-3 h-3 shrink-0" style={{ color: colour }} />
            )}
            <NameButton name={shape.name} onPick={(event) => onPick([shape.id], event)} onRename={(name) => onRename([shape.id], name, false)} />
        </li>
    );
});

function GroupRows({ item, colours, isOpen, onFlip, ...actions }: RowActions & {
    item: Extract<LayerItem, { kind: "group" }>;
    colours: Map<string, string>;
    isOpen: boolean;
    onFlip: () => void;
}) {
    const ids = item.shapes.map((shape) => shape.id);
    const allHidden = item.shapes.every((shape) => shape.hidden);
    const allSelected = ids.every((id) => actions.chosen.has(id));
    return (
        <>
            <li className={rowStyle(allSelected, allHidden)} aria-selected={allSelected} data-layer-group={item.name}>
                <EyeButton hidden={allHidden} name={item.name} onPress={() => actions.onToggle(ids)} />
                <button
                    type="button"
                    className="p-0.5 rounded hover:bg-default-100 shrink-0 cursor-pointer"
                    aria-label={isOpen ? `Fold ${item.name}` : `Unfold ${item.name}`}
                    aria-expanded={isOpen}
                    onClick={onFlip}
                >
                    {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                </button>
                <NameButton name={item.name} onPick={(event) => actions.onPick(ids, event)} onRename={(name) => actions.onRename(ids, name, true)} />
                <span className="text-xs opacity-60 shrink-0">{item.shapes.length}</span>
            </li>
            {isOpen && item.shapes.map((shape) => (
                <ShapeRow key={shape.id} shape={shape} colour={swatch(shape, colours)} depth={1} {...actions} />
            ))}
        </>
    );
}

/** The area operations, as the tools offer them. */
const COMBINE: { op: CurveBoolean; name: string; note: string }[] = [
    { op: "unite", name: "Unite", note: "Adds the selected areas together." },
    { op: "subtract", name: "Subtract", note: "Cuts the areas on top out of the bottom one - a hole, where one is inside it." },
    { op: "intersect", name: "Intersect", note: "Keeps only where the selected areas all overlap." },
    { op: "exclude", name: "Exclude", note: "Keeps only where the selected areas do not overlap." },
];

/** Two overlapping squares, filled to show what an area operation keeps. */
function CombineIcon({ op }: { op: CurveBoolean }) {
    const back = "M1.5 1.5H10.5V10.5H1.5Z";
    const front = "M5.5 5.5H14.5V14.5H5.5Z";
    const outline = { fill: "none", stroke: "currentColor", strokeWidth: 1 };
    return (
        <svg viewBox="0 0 16 16" className="w-4 h-4" aria-hidden>
            {op === "unite" && <path d="M1.5 1.5H10.5V5.5H14.5V14.5H5.5V10.5H1.5Z" fill="currentColor" />}
            {op === "subtract" && (
                <>
                    <path d="M1.5 1.5H10.5V5.5H5.5V10.5H1.5Z" fill="currentColor" />
                    <path d={front} {...outline} strokeDasharray="2 1.5" />
                </>
            )}
            {op === "intersect" && (
                <>
                    <path d={back} {...outline} />
                    <path d={front} {...outline} />
                    <path d="M5.5 5.5H10.5V10.5H5.5Z" fill="currentColor" />
                </>
            )}
            {op === "exclude" && <path d={`${back}${front}`} fill="currentColor" fillRule="evenodd" />}
        </svg>
    );
}

function ToolIcon({ name, keys, note, isDisabled, onPress, children }: {
    name: string;
    keys?: string;
    note: string;
    isDisabled: boolean;
    onPress: () => void;
    children: ReactNode;
}) {
    return (
        <Tooltip content={<Tip name={name} keys={keys} note={note} />} placement="bottom" delay={400}>
            <span className="flex">
                <Button isIconOnly size="sm" radius="sm" variant="light" aria-label={name} isDisabled={isDisabled} onPress={onPress}>
                    {children}
                </Button>
            </span>
        </Tooltip>
    );
}

/** What can be done with the selected shapes. */
function LayerTools() {
    const shapes = useCardArtStore((state) => state.shapes);
    const selectedIds = useCardArtStore((state) => state.selectedIds);
    const [note, setNote] = useState<string | null>(null);
    useEffect(() => setNote(null), [selectedIds]);

    const chosen = new Set(selectedIds);
    const combinable = canCombine(shapes, selectedIds);
    const any = selectedIds.length > 0;
    const grouped = shapes.some((shape) => chosen.has(shape.id) && shape.group);
    const bottomKeeps = " The bottom area keeps its fill, colour and name; the others are used up.";
    return (
        <div className="flex flex-col gap-1">
            <div role="toolbar" aria-label="Layer tools" className="flex flex-wrap items-center gap-0.5">
                {COMBINE.map(({ op, name, note: what }) => (
                    <ToolIcon
                        key={op}
                        name={name}
                        note={combinable ? what + bottomKeeps : `${what} Select two areas or more.`}
                        isDisabled={!combinable}
                        onPress={() => void combineSelection(op).then(setNote)}
                    >
                        <CombineIcon op={op} />
                    </ToolIcon>
                ))}
                <span className="w-px h-5 mx-1 bg-(--border)" />
                <ToolIcon name="Duplicate" keys="Ctrl+D" note="Copies of the selected shapes, just down and right of them." isDisabled={!any} onPress={duplicateSelection}>
                    <CopyPlus className="w-4 h-4" />
                </ToolIcon>
                <ToolIcon name="Up a step" keys="Ctrl+]" note="Over the next shape up. Ctrl+Shift+] goes to the top." isDisabled={!any} onPress={() => stepSelection(1)}>
                    <ArrowUp className="w-4 h-4" />
                </ToolIcon>
                <ToolIcon name="Down a step" keys="Ctrl+[" note="Under the next shape down. Ctrl+Shift+[ goes to the bottom." isDisabled={!any} onPress={() => stepSelection(-1)}>
                    <ArrowDown className="w-4 h-4" />
                </ToolIcon>
                <span className="w-px h-5 mx-1 bg-(--border)" />
                <ToolIcon name="Group" keys="Ctrl+G" note="Puts the selected shapes in a group, listed, hidden and picked out together." isDisabled={!any} onPress={groupSelection}>
                    <Group className="w-4 h-4" />
                </ToolIcon>
                <ToolIcon name="Ungroup" keys="Ctrl+Shift+G" note="Takes the selected shapes out of their groups." isDisabled={!grouped} onPress={ungroupSelection}>
                    <Ungroup className="w-4 h-4" />
                </ToolIcon>
            </div>
            {note && <p role="status" className="text-xs text-warning">{note}</p>}
        </div>
    );
}
