import type { ReactNode } from "react";
import { Button, Input, Select, SelectItem, Slider, Switch } from "@heroui/react";
import { Activity, Blend, BringToFront, EyeOff, Moon, RotateCcw, Scissors, SendToBack, Spline, Sun, Trash2 } from "lucide-react";
import { useCardArtStore } from "../../stores/cardArtStore";
import { FILL_INSET, PATTERNS, fillInset, getPattern, paramsWithDefaults, withPattern } from "../../utils/cardArt/patterns";
import {
    ADJUSTMENTS, ADJUST_MAX, ADJUST_MIN, LIGHTNESS, adjustValue, changesImage, stepLightness,
    withAdjustment, withImageAdjust,
} from "../../utils/cardArt/adjust";
import { canLoop, curveCount, hasHandles, setAllSmooth, shapeRings } from "../../utils/cardArt/geometry";
import { AREA_COLOURS, areaColours, colourName } from "../../utils/cardArt/shapes";
import type { AreaShape, Shape } from "../../utils/cardArt/types";

type ShapeChange = (shape: Shape) => Shape;

interface ChangeProps {
    update: (change: ShapeChange) => void;
    previewChange: (change: ShapeChange) => void;
}

/** Applies a change to the area only; the shape list may hold either kind. */
function forArea(change: (area: AreaShape) => AreaShape): ShapeChange {
    return (shape) => (shape.kind === "area" ? change(shape) : shape);
}

function formatValue(value: number, step: number, unit: string): string {
    const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    const number = value.toFixed(decimals);
    if (unit === "") return number;
    return unit === "°" || unit === "%" ? `${number}${unit}` : `${number} ${unit}`;
}

function formatPercent(value: number): string {
    return `${value > 0 ? "+" : ""}${value}%`;
}

/** Lightness first: it is the one with buttons, and the one most reached for. */
const SHOWN_ADJUSTMENTS = [
    ...ADJUSTMENTS.filter((adjustment) => adjustment.key === LIGHTNESS),
    ...ADJUSTMENTS.filter((adjustment) => adjustment.key !== LIGHTNESS),
];

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-3 pt-4 border-t border-(--border)">
            <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider opacity-70">{title}</h4>
                {note && <p className="text-xs opacity-60 mt-1">{note}</p>}
            </div>
            {children}
        </section>
    );
}

/** What the pen draws in the area. */
function PenControls({ area, update, previewChange }: { area: AreaShape } & ChangeProps) {
    const endPreview = useCardArtStore((state) => state.endPreview);
    const pattern = getPattern(area.fill.type);
    const params = pattern ? paramsWithDefaults(pattern, area.fill.params) : {};

    return (
        <Section title="Pen" note="Drawn by the cutter, from the DXF.">
            <Select
                label="Fill"
                size="sm"
                variant="flat"
                radius="sm"
                labelPlacement="outside"
                selectedKeys={pattern ? new Set([pattern.id]) : new Set<string>()}
                placeholder={pattern ? undefined : `Unknown pattern "${area.fill.type}"`}
                disallowEmptySelection
                onSelectionChange={(keys) => {
                    if (keys === "all") return;
                    const [key] = Array.from(keys);
                    if (key !== undefined) update(forArea((a) => ({ ...a, fill: withPattern(a.fill, String(key)) })));
                }}
                classNames={{ trigger: "cursor-pointer" }}
            >
                {PATTERNS.map((option) => (
                    <SelectItem key={option.id} description={option.description}>
                        {option.label}
                    </SelectItem>
                ))}
            </Select>

            {pattern?.params.filter((param) => !param.onlyWhen || params[param.onlyWhen.key] === param.onlyWhen.value).map((param) => (param.options ? (
                <Select
                    key={param.key}
                    label={param.label}
                    size="sm"
                    variant="flat"
                    radius="sm"
                    labelPlacement="outside"
                    selectedKeys={new Set([String(params[param.key])])}
                    disallowEmptySelection
                    onSelectionChange={(keys) => {
                        if (keys === "all") return;
                        const [key] = Array.from(keys);
                        if (key === undefined) return;
                        update(forArea((a) => ({
                            ...a,
                            fill: { ...a.fill, params: { ...a.fill.params, [param.key]: Number(key) } },
                        })));
                    }}
                    classNames={{ trigger: "cursor-pointer" }}
                >
                    {param.options.map((option) => (
                        <SelectItem key={String(option.value)}>{option.label}</SelectItem>
                    ))}
                </Select>
            ) : (
                <Slider
                    key={param.key}
                    size="sm"
                    label={param.label}
                    minValue={param.min}
                    maxValue={param.max}
                    step={param.step}
                    value={params[param.key]}
                    getValue={(value) => formatValue(Array.isArray(value) ? value[0] : value, param.step, param.unit)}
                    onChange={(value) => {
                        const next = Array.isArray(value) ? value[0] : value;
                        previewChange(forArea((a) => ({
                            ...a,
                            fill: { ...a.fill, params: { ...a.fill.params, [param.key]: next } },
                        })));
                    }}
                    onChangeEnd={() => endPreview()}
                />
            )))}

            {pattern && pattern.id !== "none" && (
                <div className="flex flex-col gap-1">
                    <Slider
                        size="sm"
                        label="Inset"
                        minValue={FILL_INSET.min}
                        maxValue={FILL_INSET.max}
                        step={FILL_INSET.step}
                        value={fillInset(area)}
                        getValue={(value) => formatValue(Array.isArray(value) ? value[0] : value, FILL_INSET.step, "mm")}
                        onChange={(value) => {
                            const inset = Array.isArray(value) ? value[0] : value;
                            previewChange(forArea((a) => {
                                // None at 0, as an area that never had one.
                                const next: AreaShape = { ...a, inset };
                                if (inset <= 0) delete next.inset;
                                return next;
                            }));
                        }}
                        onChangeEnd={() => endPreview()}
                    />
                    <span className="text-xs opacity-60">
                        Stops the fill this far inside the edge. Half your pen's line keeps a
                        solid fill's ink inside the area.
                    </span>
                </div>
            )}

            <Switch
                size="sm"
                isSelected={area.outline}
                onValueChange={(outline) => update(forArea((a) => ({ ...a, outline })))}
            >
                Draw the outline
            </Switch>
        </Section>
    );
}

/** What the area does to the printed card underneath it. */
function ImageControls({ area, update, previewChange }: { area: AreaShape } & ChangeProps) {
    const endPreview = useCardArtStore((state) => state.endPreview);
    const hasImage = useCardArtStore((state) => !!state.image);
    const lighter = stepLightness(area.adjust, "lighter");
    const darker = stepLightness(area.adjust, "darker");

    return (
        <Section
            title="Card image"
            note={hasImage
                ? "Changes the printed art inside the area. Save Image writes the result."
                : "Changes the printed art inside the area, once the card has an image."}
        >
            <div className="grid grid-cols-2 gap-2">
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<Sun className="w-4 h-4" />}
                    isDisabled={lighter === area.adjust}
                    onPress={() => update(forArea((a) => withImageAdjust(a, stepLightness(a.adjust, "lighter"))))}
                >
                    Lighter
                </Button>
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<Moon className="w-4 h-4" />}
                    isDisabled={darker === area.adjust}
                    onPress={() => update(forArea((a) => withImageAdjust(a, stepLightness(a.adjust, "darker"))))}
                >
                    Darker
                </Button>
            </div>

            {SHOWN_ADJUSTMENTS.map((adjustment) => (
                <Slider
                    key={adjustment.key}
                    size="sm"
                    label={adjustment.label}
                    minValue={ADJUST_MIN}
                    maxValue={ADJUST_MAX}
                    step={1}
                    fillOffset={0}
                    value={adjustValue(area.adjust, adjustment.key)}
                    getValue={(value) => formatPercent(Array.isArray(value) ? value[0] : value)}
                    onChange={(value) => {
                        const next = Array.isArray(value) ? value[0] : value;
                        previewChange(forArea((a) => withImageAdjust(a, withAdjustment(a.adjust, adjustment.key, next))));
                    }}
                    onChangeEnd={() => endPreview()}
                />
            ))}

            <Button
                size="sm"
                radius="sm"
                variant="light"
                className="self-start"
                startContent={<RotateCcw className="w-4 h-4" />}
                isDisabled={!changesImage(area.adjust)}
                onPress={() => update(forArea((a) => withImageAdjust(a, undefined)))}
            >
                Leave the image as it is
            </Button>
        </Section>
    );
}

/** The path itself: its points, and for an area its holes. */
function PathControls({ shape, update }: { shape: Shape; update: (change: ShapeChange) => void }) {
    const setTool = useCardArtStore((state) => state.setTool);
    const tool = useCardArtStore((state) => state.tool);
    const createBackground = useCardArtStore((state) => state.createBackground);
    const { curves, points } = curveCount(shape);
    const bent = shapeRings(shape).some((ring) => ring.some(hasHandles));

    return (
        <Section
            title="Path"
            note={
                "Select a point on the card to show its handles, and drag them to shape the curve - with Alt to move one on its own. "
                + "Double-click a point, or press C, to switch it between corner and smooth; Alt-drag from a point to pull out new handles. "
                + "Double-click the path to add a point."
            }
        >
            <div className="grid grid-cols-2 gap-2">
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<Activity className="w-4 h-4" />}
                    isDisabled={curves === 0 && !bent}
                    onPress={() => update((s) => setAllSmooth(s, false))}
                >
                    All corners
                </Button>
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<Spline className="w-4 h-4" />}
                    isDisabled={curves === points}
                    onPress={() => update((s) => setAllSmooth(s, true))}
                >
                    All curves
                </Button>
            </div>

            {shape.kind === "line" && (
                <Switch
                    size="sm"
                    isSelected={shape.closed}
                    isDisabled={!shape.closed && !canLoop(shape.points)}
                    onValueChange={(closed) => update((s) => (s.kind === "line" ? { ...s, closed } : s))}
                >
                    Closed loop
                </Switch>
            )}

            {shape.kind === "area" && (
                <div className="flex flex-col gap-2">
                    <div className="flex gap-2">
                        <Button
                            size="sm"
                            radius="sm"
                            variant={tool === "hole" ? "solid" : "ghost"}
                            startContent={<Scissors className="w-4 h-4" />}
                            onPress={() => setTool(tool === "hole" ? "select" : "hole")}
                        >
                            {tool === "hole" ? "Cancel hole" : "Cut a hole"}
                        </Button>
                        {shape.rings.length > 1 && (
                            <Button
                                size="sm"
                                radius="sm"
                                variant="light"
                                onPress={() => update(forArea((a) => ({ ...a, rings: a.rings.slice(0, 1) })))}
                            >
                                Remove {shape.rings.length === 2 ? "hole" : `${shape.rings.length - 1} holes`}
                            </Button>
                        )}
                    </div>
                    <span className="text-xs opacity-60">
                        A hole is left alone by the fill and the image changes - trace around the part
                        of the area to keep clear.
                    </span>
                    <Button
                        size="sm"
                        radius="sm"
                        variant="ghost"
                        className="self-start"
                        startContent={<Blend className="w-4 h-4" />}
                        onPress={createBackground}
                    >
                        Create background (B)
                    </Button>
                    <span className="text-xs opacity-60">
                        Adds a new area of everything on the card outside this one, to fill with a
                        pattern of its own. Shift-click more areas first - or Shift-drag across them -
                        to go round them all.
                    </span>
                </div>
            )}
        </Section>
    );
}

/**
 * The colour an area is shown in, to tell it from the areas round it - and
 * the DXF file it is saved to, which areas of the same colour share.
 */
function ColourPicker({ area, update }: { area: AreaShape; update: (change: ShapeChange) => void }) {
    const shapes = useCardArtStore((state) => state.shapes);
    const current = areaColours(shapes).get(area.id);
    return (
        <div className="flex items-center gap-2" role="radiogroup" aria-label="Colour">
            <span className="text-xs opacity-70 mr-1">Colour</span>
            {AREA_COLOURS.map((colour) => (
                <button
                    key={colour}
                    type="button"
                    role="radio"
                    aria-checked={colour === current}
                    aria-label={colourName(colour)}
                    title={`${colourName(colour)} - saved to the ${colourName(colour)} DXF, with the other ${colourName(colour)} areas`}
                    onClick={() => update(forArea((a) => ({ ...a, colour })))}
                    className={`w-5 h-5 rounded-full cursor-pointer transition ${colour === current ? "ring-2 ring-offset-2 ring-offset-(--bg-surface) ring-white" : "opacity-70 hover:opacity-100"}`}
                    style={{ backgroundColor: colour }}
                />
            ))}
        </div>
    );
}

/**
 * Where an area sits in the stack. An area on top keeps any overlap with
 * those under it, so this is how to choose which pattern fills it.
 */
function OrderControls({ area }: { area: AreaShape }) {
    const arrange = useCardArtStore((state) => state.arrange);
    const areas = useCardArtStore((state) => state.shapes).filter((s) => s.kind === "area" && !s.hidden);
    const atFront = areas[areas.length - 1]?.id === area.id;
    const atBack = areas[0]?.id === area.id;
    return (
        <div className="flex flex-col gap-1">
            <div className="flex gap-2">
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<BringToFront className="w-4 h-4" />}
                    isDisabled={atFront}
                    onPress={() => arrange("front")}
                >
                    Bring to front
                </Button>
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<SendToBack className="w-4 h-4" />}
                    isDisabled={atBack}
                    onPress={() => arrange("back")}
                >
                    Send to back
                </Button>
            </div>
            <span className="text-xs opacity-60">
                Where areas overlap, the one on top is filled and the one under it is not
                (Ctrl+Shift+] and Ctrl+Shift+[).
            </span>
        </div>
    );
}

/** Settings for the selected shape. */
export function ShapeProperties({ shape }: { shape: Shape }) {
    const commit = useCardArtStore((state) => state.commit);
    const preview = useCardArtStore((state) => state.preview);
    const endPreview = useCardArtStore((state) => state.endPreview);
    const select = useCardArtStore((state) => state.select);

    const update = (change: ShapeChange) =>
        commit((list) => list.map((s) => (s.id === shape.id ? change(s) : s)));
    const previewChange = (change: ShapeChange) =>
        preview((list) => list.map((s) => (s.id === shape.id ? change(s) : s)));

    return (
        <div className="flex flex-col gap-4">
            <Input
                size="sm"
                radius="sm"
                variant="flat"
                label="Name"
                labelPlacement="outside"
                value={shape.name}
                onValueChange={(name) => previewChange((s) => ({ ...s, name }))}
                onBlur={() => endPreview()}
            />

            {shape.kind === "area" && (
                <>
                    <ColourPicker area={shape} update={update} />
                    <PenControls area={shape} update={update} previewChange={previewChange} />
                    <OrderControls area={shape} />
                    <ImageControls area={shape} update={update} previewChange={previewChange} />
                </>
            )}

            <PathControls shape={shape} update={update} />

            <div className="flex gap-2">
                <Button
                    size="sm"
                    radius="sm"
                    variant="light"
                    startContent={<EyeOff className="w-4 h-4" />}
                    onPress={() => {
                        update((s) => ({ ...s, hidden: true }));
                        select(null);
                    }}
                >
                    Hide
                </Button>
                <Button
                    size="sm"
                    radius="sm"
                    color="danger"
                    variant="light"
                    startContent={<Trash2 className="w-4 h-4" />}
                    onPress={() => {
                        commit((list) => list.filter((s) => s.id !== shape.id));
                        select(null);
                    }}
                >
                    Delete {shape.kind === "area" ? "area" : "line"}
                </Button>
            </div>
        </div>
    );
}
