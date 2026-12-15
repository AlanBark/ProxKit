import { useState } from "react";
import { useNavigate } from "react-router";
import { Button, NumberInput, Switch, Tooltip } from "@heroui/react";
import {
    AlertTriangle, Check, ChevronRight, CloudDownload, Download, Eye, EyeOff, FolderOpen, ImageDown,
    Library, PenLine, Pentagon, Save, SunDim,
} from "lucide-react";
import { Box } from "../Box";
import { SaveProjectModal } from "../Settings/SaveProjectModal";
import { MPCFillImageModal } from "./MPCFillImageModal";
import { ShapeProperties } from "./ShapeProperties";
import { textStyles } from "../../theme/classNames";
import { useCardArtStore } from "../../stores/cardArtStore";
import { useAppSettingsStore } from "../../stores/appSettingsStore";
import { useCardArtProject } from "../../hooks/useCardArtProject";
import { useCardArtExport } from "../../hooks/useCardArtExport";
import type { SaveState } from "../../hooks/useProjectAutosave";
import type { ImageSource } from "../../types/card";
import { basename, dirname } from "../../utils/paths";
import { cardNameFromPath } from "../../utils/cardArt/images";
import { pickCardImage } from "../../utils/cardArt/pickImage";
import { hasDrawableShapes } from "../../utils/cardArt/dxf";
import { getPattern } from "../../utils/cardArt/patterns";
import { changesImage } from "../../utils/cardArt/adjust";
import { adjustingAreas } from "../../utils/cardArt/renderImage";
import { CARD_ART_EXTENSION } from "../../utils/cardArt/format";
import type { Shape } from "../../utils/cardArt/types";

const EXTENSION_PATTERN = new RegExp(`\\.${CARD_ART_EXTENSION}$`, "i");

function describe(error: unknown, fallback: string): string {
    if (typeof error === "string") return error;
    if (error instanceof Error) return error.message;
    return fallback;
}

function imageName(image: ImageSource | null): string | null {
    if (!image) return null;
    return image.kind === "path" ? cardNameFromPath(image.path) : "Image";
}

/** The card's artwork: where it comes from, and how much bleed it carries. */
function CardImagePanel() {
    const image = useCardArtStore((state) => state.image);
    const missingImage = useCardArtStore((state) => state.missingImage);
    const bleed = useCardArtStore((state) => state.bleed);
    const setImage = useCardArtStore((state) => state.setImage);
    const setBleed = useCardArtStore((state) => state.setBleed);
    const libraryFolder = useAppSettingsStore((state) => state.libraryFolder);

    const [isMpcFillOpen, setIsMpcFillOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const choose = async (title: string, defaultPath?: string) => {
        setError(null);
        try {
            const source = await pickCardImage({ title, defaultPath });
            if (source) setImage(source);
        } catch (caught) {
            setError(describe(caught, "Could not open that image"));
        }
    };

    return (
        <div className="flex flex-col gap-4">
            {image ? (
                <p
                    className={`text-sm font-medium truncate ${textStyles.primary}`}
                    title={image.kind === "path" ? image.path : undefined}
                >
                    {imageName(image)}
                </p>
            ) : missingImage ? (
                <p className="text-sm text-warning break-words">
                    {missingImage.fileName} could not be found. Choose it again to relink it.
                </p>
            ) : (
                <p className="text-sm opacity-60">No artwork yet.</p>
            )}

            <div className="grid grid-cols-3 gap-2">
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<FolderOpen className="w-4 h-4 shrink-0" />}
                    onPress={() => choose("Open card art")}
                >
                    Open
                </Button>
                {/* Only there to say why it is greyed out. */}
                <Tooltip content="Set a library folder in Settings first" isDisabled={!!libraryFolder} delay={400}>
                    {/* A disabled button cannot show a tooltip; the span can. */}
                    <span className="flex">
                        <Button
                            size="sm"
                            radius="sm"
                            variant="ghost"
                            className="w-full"
                            isDisabled={!libraryFolder}
                            startContent={<Library className="w-4 h-4 shrink-0" />}
                            onPress={() => libraryFolder && choose("Card art from the library", libraryFolder)}
                        >
                            Library
                        </Button>
                    </span>
                </Tooltip>
                <Button
                    size="sm"
                    radius="sm"
                    variant="ghost"
                    startContent={<CloudDownload className="w-4 h-4 shrink-0" />}
                    onPress={() => setIsMpcFillOpen(true)}
                >
                    MPCFill
                </Button>
            </div>

            <NumberInput
                label="Image bleed"
                description="How far the image runs past the card's edge: 3 mm for MPCFill images, 0 for images cut to the card."
                value={bleed}
                onValueChange={(value) => {
                    if (Number.isFinite(value)) setBleed(Math.min(10, Math.max(0, value)));
                }}
                minValue={0}
                maxValue={10}
                step={0.1}
                size="sm"
                variant="flat"
                radius="sm"
                labelPlacement="outside"
                endContent={<span className="text-default-400 text-xs pointer-events-none shrink-0">mm</span>}
            />

            {error && <p className="text-sm text-danger break-words">{error}</p>}

            <MPCFillImageModal
                isOpen={isMpcFillOpen}
                onClose={() => setIsMpcFillOpen(false)}
                onPicked={setImage}
            />
        </div>
    );
}

function shapeDetail(shape: Shape): string {
    if (shape.kind === "line") return shape.closed ? "Loop" : "Line";
    const fill = getPattern(shape.fill.type)?.label ?? "Unknown fill";
    const holes = shape.rings.length - 1;
    return holes > 0 ? `${fill} · ${holes} hole${holes === 1 ? "" : "s"}` : fill;
}

/** Every shape, in drawing order. Clicking one selects it; Shift or Ctrl adds it to the selection. */
function ShapeList() {
    const shapes = useCardArtStore((state) => state.shapes);
    const selectedIds = useCardArtStore((state) => state.selectedIds);
    const select = useCardArtStore((state) => state.select);
    const selectShapes = useCardArtStore((state) => state.selectShapes);
    const commit = useCardArtStore((state) => state.commit);

    if (shapes.length === 0) {
        return (
            <p className="text-sm opacity-60">
                Nothing traced yet. Use the area tool (A) to outline a region to fill, the line
                tool (L) to draw a stroke, or the text tool (T) to trace the card's text.
            </p>
        );
    }

    return (
        <ul className="flex flex-col gap-1">
            {shapes.map((shape) => {
                const isSelected = selectedIds.includes(shape.id);
                return (
                    <li
                        key={shape.id}
                        className={`flex items-center gap-1 rounded-md pr-1 transition ${isSelected ? "bg-primary/20" : "hover:bg-(--bg-hover)"}`}
                    >
                        <button
                            type="button"
                            aria-pressed={isSelected}
                            onClick={(event) => {
                                if (event.shiftKey || event.ctrlKey || event.metaKey) selectShapes([shape.id], "toggle");
                                else select(shape.id);
                            }}
                            className={`grow min-w-0 flex items-center gap-2 px-2 py-1.5 text-left cursor-pointer ${shape.hidden ? "opacity-50" : ""}`}
                        >
                            {shape.kind === "area"
                                ? <Pentagon className="w-4 h-4 shrink-0 text-cyan-400" />
                                : <PenLine className="w-4 h-4 shrink-0 text-pink-400" />}
                            <span className={`truncate text-sm ${textStyles.primary}`}>
                                {shape.name || "Untitled"}
                            </span>
                            {shape.kind === "area" && changesImage(shape.adjust) && (
                                <span title="Image adjusted" className="shrink-0 flex">
                                    <SunDim className="w-3.5 h-3.5 text-warning" />
                                </span>
                            )}
                            <span className="ml-auto shrink-0 text-xs opacity-50">{shapeDetail(shape)}</span>
                        </button>
                        <button
                            type="button"
                            aria-label={shape.hidden ? `Show ${shape.name}` : `Hide ${shape.name}`}
                            title={shape.hidden ? "Show" : "Hide"}
                            onClick={() => commit((list) => list.map((s) => (
                                s.id === shape.id ? { ...s, hidden: !s.hidden } : s
                            )))}
                            className="p-1 rounded opacity-60 hover:opacity-100 cursor-pointer"
                        >
                            {shape.hidden ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

/** What can be done with several shapes selected at once. */
function SelectedShapes({ ids }: { ids: string[] }) {
    const commit = useCardArtStore((state) => state.commit);
    const select = useCardArtStore((state) => state.select);
    const remove = () => {
        const gone = new Set(ids);
        commit((list) => list.filter((shape) => !gone.has(shape.id)));
        select(null);
    };
    return (
        <div className="flex items-center gap-2">
            <span className={`text-sm ${textStyles.secondary}`}>{ids.length} shapes selected</span>
            <Button size="sm" color="danger" variant="flat" className="ml-auto" onPress={remove}>
                Delete {ids.length}
            </Button>
        </div>
    );
}

/** Project actions, artwork, shapes and the selected shape's settings. */
export function CardArtSidebar({ saveState }: { saveState: SaveState }) {
    const navigate = useNavigate();
    const projectPath = useCardArtStore((state) => state.projectPath);
    const image = useCardArtStore((state) => state.image);
    const missingImage = useCardArtStore((state) => state.missingImage);
    const shapes = useCardArtStore((state) => state.shapes);
    const selectedId = useCardArtStore((state) => state.selectedId);
    const selectedIds = useCardArtStore((state) => state.selectedIds);
    const includeCardOutline = useCardArtStore((state) => state.includeCardOutline);
    const setIncludeCardOutline = useCardArtStore((state) => state.setIncludeCardOutline);

    const { saveAs, isBusy: isSavingProject } = useCardArtProject();
    const { exportDxf, exportImage, busy, error: exportError, savedPath } = useCardArtExport();
    const [isSaveOpen, setIsSaveOpen] = useState(false);
    // Remounts the save dialog each time, so it starts from the card's name.
    const [saveDialogKey, setSaveDialogKey] = useState(0);

    const selected = shapes.find((shape) => shape.id === selectedId) ?? null;
    const projectName = projectPath ? basename(projectPath).replace(EXTENSION_PATTERN, "") : null;
    const suggestedName = imageName(image) ?? "";
    const hasWork = !!image || !!missingImage || shapes.length > 0;
    const exportName = projectName ?? (suggestedName || "card-art");
    const canDraw = hasDrawableShapes(shapes);
    const changesArt = adjustingAreas(shapes).length > 0;

    // An unsaved project has no file to go back to, so leaving discards it.
    const handleLeave = async () => {
        if (!projectPath && hasWork) {
            const { ask } = await import("@tauri-apps/plugin-dialog");
            const discard = await ask("This card art has not been saved. Discard it?", {
                title: "Unsaved card art",
                kind: "warning",
            });
            if (!discard) return;
        }
        navigate("/");
    };

    return (
        <div className="w-96 shrink-0 flex flex-col gap-4 overflow-y-auto pr-1">
            <Box>
                <div className="flex flex-col gap-3">
                    <div className="flex items-center gap-2 text-lg mb-2 min-w-0">
                        <button onClick={handleLeave} className="hover:opacity-70 transition cursor-pointer shrink-0">
                            <span className={textStyles.primary}>ProxKit</span>
                        </button>
                        <ChevronRight className="w-4 h-4 opacity-50 shrink-0" />
                        <span className={`${textStyles.secondary} shrink-0`}>Card Art</span>
                        <ChevronRight className="w-4 h-4 opacity-50 shrink-0" />
                        <h1 className={`font-bold truncate ${textStyles.primary}`}>{projectName ?? "Untitled"}</h1>
                    </div>

                    {/* As in print-and-cut: an action until the project has a
                        file, the autosave indicator after. */}
                    <Button
                        onPress={() => {
                            setSaveDialogKey((key) => key + 1);
                            setIsSaveOpen(true);
                        }}
                        isDisabled={!!projectPath || !hasWork}
                        isLoading={saveState.kind === "saving"}
                        color={saveState.kind === "error" ? "danger" : "default"}
                        variant="ghost"
                        title={saveState.kind === "error" ? saveState.message : undefined}
                    >
                        <span className="flex items-center justify-center gap-2">
                            {!projectPath ? (
                                <>
                                    <Save className="w-5 h-5" />
                                    Save
                                </>
                            ) : saveState.kind === "saving" ? (
                                "Saving…"
                            ) : saveState.kind === "error" ? (
                                <>
                                    <AlertTriangle className="w-5 h-5" />
                                    Not saved
                                </>
                            ) : (
                                <>
                                    <Check className="w-5 h-5" />
                                    Saved
                                </>
                            )}
                        </span>
                    </Button>

                    <div className="grid grid-cols-2 gap-3">
                        <Button
                            onPress={() => exportDxf(exportName)}
                            isDisabled={!canDraw || busy !== null}
                            isLoading={busy === "dxf"}
                            color={canDraw ? "success" : "default"}
                            variant="ghost"
                        >
                            <span className="flex items-center justify-center gap-2">
                                <Download className="w-5 h-5" />
                                Save DXF
                            </span>
                        </Button>
                        <Button
                            onPress={() => exportImage(exportName)}
                            isDisabled={!image || busy !== null}
                            isLoading={busy === "image"}
                            color={image && changesArt ? "success" : "default"}
                            variant="ghost"
                        >
                            <span className="flex items-center justify-center gap-2">
                                <ImageDown className="w-5 h-5" />
                                Save Image
                            </span>
                        </Button>
                    </div>

                    <Switch size="sm" isSelected={includeCardOutline} onValueChange={setIncludeCardOutline}>
                        Include the card outline in the DXF
                    </Switch>
                    <span className="text-xs opacity-60 -mt-2">
                        For lining the sketch up with the card in Studio. Coordinates start at the
                        card's bottom-left corner.
                    </span>

                    {exportError && <p className="text-sm text-danger break-words">{exportError}</p>}
                    {savedPath && !exportError && (
                        <p className="text-sm text-success break-words">
                            Saved {basename(savedPath)} to {dirname(savedPath) ?? "disk"}
                        </p>
                    )}
                </div>
            </Box>

            <Box title="Card">
                <CardImagePanel />
            </Box>

            <Box title="Shapes">
                <ShapeList />
            </Box>

            {selected && (
                <Box title={selected.kind === "area" ? "Area" : "Line"}>
                    <ShapeProperties key={selected.id} shape={selected} />
                </Box>
            )}
            {selectedIds.length > 1 && (
                <Box title="Selection">
                    <SelectedShapes ids={selectedIds} />
                </Box>
            )}

            <SaveProjectModal
                key={saveDialogKey}
                isOpen={isSaveOpen}
                onClose={() => setIsSaveOpen(false)}
                onSave={saveAs}
                isBusy={isSavingProject}
                title="Save Card Art"
                initialName={suggestedName}
            />
        </div>
    );
}
