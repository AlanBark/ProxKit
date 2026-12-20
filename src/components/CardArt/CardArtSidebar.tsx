import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Button, NumberInput, Switch, Tooltip } from "@heroui/react";
import {
    AlertTriangle, Blend, Check, ChevronRight, CloudDownload, Download, EyeOff, FolderOpen, ImageDown, Library, Save,
} from "lucide-react";
import { Box } from "../Box";
import { SaveProjectModal } from "../Settings/SaveProjectModal";
import { LayersPanel } from "./LayersPanel";
import { MPCFillImageModal } from "./MPCFillImageModal";
import { ShapeProperties } from "./ShapeProperties";
import { textStyles } from "../../theme/classNames";
import { useCardArtStore } from "../../stores/cardArtStore";
import { useAppSettingsStore } from "../../stores/appSettingsStore";
import { useCardArtProject } from "../../hooks/useCardArtProject";
import { fileBase, useCardArtExport } from "../../hooks/useCardArtExport";
import type { SaveState } from "../../hooks/useProjectAutosave";
import type { ImageSource } from "../../types/card";
import { basename } from "../../utils/paths";
import { cardNameFromPath } from "../../utils/cardArt/images";
import { pickCardImage } from "../../utils/cardArt/pickImage";
import { dxfFileName, dxfParts, type DxfPart } from "../../utils/cardArt/dxf";
import { adjustingAreas } from "../../utils/cardArt/renderImage";
import { CARD_ART_EXTENSION } from "../../utils/cardArt/format";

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

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The DXF files Save DXF writes, each by the colour it is shown in. */
function DxfFileList({ parts, base }: { parts: DxfPart[]; base: string }) {
    return (
        <ul className="flex flex-col gap-1" aria-label="DXF files">
            {parts.map((part) => (
                <li key={part.name} className="flex items-center gap-2 text-xs min-w-0">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: part.colour }} />
                    <span className={`truncate ${textStyles.primary}`}>{dxfFileName(base, part)}</span>
                    <span className="ml-auto shrink-0 opacity-60">
                        {plural(part.ids.length, part.kind === "lines" ? "line" : "area")}
                    </span>
                </li>
            ))}
        </ul>
    );
}

/** What can be done with several shapes selected at once. */
function SelectedShapes({ ids }: { ids: string[] }) {
    const shapes = useCardArtStore((state) => state.shapes);
    const commit = useCardArtStore((state) => state.commit);
    const select = useCardArtStore((state) => state.select);
    const createBackground = useCardArtStore((state) => state.createBackground);
    const chosen = new Set(ids);
    const areas = shapes.filter((shape) => shape.kind === "area" && chosen.has(shape.id)).length;

    const hide = () => {
        commit((list) => list.map((shape) => (chosen.has(shape.id) ? { ...shape, hidden: true } : shape)));
        select(null);
    };
    const remove = () => {
        commit((list) => list.filter((shape) => !chosen.has(shape.id)));
        select(null);
    };
    return (
        <div className="flex flex-col gap-3">
            <span className={`text-sm ${textStyles.secondary}`}>
                {plural(ids.length, "shape")} selected{areas > 0 && areas < ids.length ? `, ${plural(areas, "area")}` : ""}
            </span>
            <div className="flex flex-wrap items-center gap-2">
                {areas > 0 && (
                    <Button size="sm" variant="flat" startContent={<Blend className="w-4 h-4" />} onPress={createBackground}>
                        Background
                    </Button>
                )}
                <Button size="sm" variant="flat" startContent={<EyeOff className="w-4 h-4" />} onPress={hide}>
                    Hide
                </Button>
                <Button size="sm" color="danger" variant="flat" className="ml-auto" onPress={remove}>
                    Delete {ids.length}
                </Button>
            </div>
            {areas > 0 && (
                <span className="text-xs opacity-60">
                    Background (B) adds a new area of everything on the card outside the selected
                    areas, to fill with a pattern of its own.
                </span>
            )}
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
    const { exportDxf, exportImage, busy, error: exportError, saved } = useCardArtExport();
    const [isSaveOpen, setIsSaveOpen] = useState(false);
    // Remounts the save dialog each time, so it starts from the card's name.
    const [saveDialogKey, setSaveDialogKey] = useState(0);

    const selected = shapes.find((shape) => shape.id === selectedId) ?? null;
    const projectName = projectPath ? basename(projectPath).replace(EXTENSION_PATTERN, "") : null;
    const suggestedName = imageName(image) ?? "";
    const hasWork = !!image || !!missingImage || shapes.length > 0;
    const exportName = projectName ?? (suggestedName || "card-art");
    const parts = useMemo(() => dxfParts(shapes), [shapes]);
    const canDraw = parts.length > 0;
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
                                {parts.length > 1 ? "Save DXFs" : "Save DXF"}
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

                    {canDraw && (
                        <div className="flex flex-col gap-2">
                            <span className="text-xs opacity-60">
                                A DXF for each colour of area, and one for the lines - a job each in
                                Studio. Give areas for the same job the same colour. Every file is the
                                card's size, so centring them lines them up.
                            </span>
                            <DxfFileList parts={parts} base={fileBase(exportName)} />
                        </div>
                    )}

                    <Switch size="sm" isSelected={includeCardOutline} onValueChange={setIncludeCardOutline}>
                        Include the card outline in each DXF
                    </Switch>
                    <span className="text-xs opacity-60 -mt-2">
                        Without it, a dot just off two of the card's corners marks out its size.
                        Open the files in Studio with DXF set to As-is (Preferences, Import), or
                        they are scaled to fit the page.
                    </span>

                    {exportError && <p className="text-sm text-danger break-words">{exportError}</p>}
                    {saved && !exportError && (
                        <p className="text-sm text-success break-words">
                            Saved {saved.names.join(", ")} to {saved.folder || "disk"}
                        </p>
                    )}
                </div>
            </Box>

            <Box title="Card">
                <CardImagePanel />
            </Box>

            <Box title="Layers">
                <LayersPanel />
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
