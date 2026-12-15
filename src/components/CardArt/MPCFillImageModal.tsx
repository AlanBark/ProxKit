import { useRef, useState } from "react";
import {
    Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner,
} from "@heroui/react";
import { CloudDownload, FileUp } from "lucide-react";
import { useAppSettingsStore } from "../../stores/appSettingsStore";
import type { ImageSource } from "../../types/card";
import { fetchIntoLibrary } from "../../utils/library";
import { parseMPCFillXML } from "../../utils/mpcfill/xmlParser";
import { orderImages, parseDriveReference, type OrderImage } from "../../utils/cardArt/images";
import { LibraryFolderSetting } from "../Settings/LibraryFolderSetting";
import { textStyles } from "../../theme/classNames";

interface MPCFillImageModalProps {
    isOpen: boolean;
    onClose: () => void;
    onPicked: (source: ImageSource) => void;
}

/** Lists longer than this get a filter box. */
const FILTER_THRESHOLD = 8;

function describe(error: unknown): string {
    if (typeof error === "string") return error;
    if (error instanceof Error) return error.message;
    return "Could not fetch that image";
}

/**
 * Picks card art from MPCFill: one image out of an order's XML, or any image
 * by its Drive link or id.
 *
 * Images are fetched into the image library - or found there, if already
 * downloaded - because a project can only name a file on disk, and the Drive
 * id it keeps is what lets it fetch the image again later.
 */
export function MPCFillImageModal({ isOpen, onClose, onPicked }: MPCFillImageModalProps) {
    const libraryFolder = useAppSettingsStore((state) => state.libraryFolder);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [orderName, setOrderName] = useState<string | null>(null);
    const [images, setImages] = useState<OrderImage[]>([]);
    const [filter, setFilter] = useState("");
    const [reference, setReference] = useState("");
    const [fetchingId, setFetchingId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const referenceId = parseDriveReference(reference);
    const visibleImages = filter.trim()
        ? images.filter((image) => image.label.toLowerCase().includes(filter.trim().toLowerCase()))
        : images;

    const fetchImage = async (id: string, name: string) => {
        if (!libraryFolder || fetchingId) return;
        setError(null);
        setFetchingId(id);
        try {
            const source = await fetchIntoLibrary(libraryFolder, id, name);
            onPicked(source);
            onClose();
        } catch (caught) {
            setError(describe(caught));
        } finally {
            setFetchingId(null);
        }
    };

    const handleXml = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;

        setError(null);
        const result = parseMPCFillXML(await file.text());
        const found = orderImages(result.order);
        if (found.length === 0) {
            setImages([]);
            setOrderName(null);
            setError(result.errors[0] ?? "No cards were found in that XML file.");
            return;
        }
        setImages(found);
        setOrderName(file.name);
        setFilter("");
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} size="lg" scrollBehavior="inside" className="border-1">
            <ModalContent>
                <ModalHeader className="flex flex-col gap-1">
                    Card art from MPCFill
                    <span className="text-xs font-normal text-default-500">
                        The image is saved to your image library and reused from there.
                    </span>
                </ModalHeader>

                <ModalBody className="gap-5">
                    {!libraryFolder && (
                        <div className="flex flex-col gap-2 p-3 rounded-lg border border-warning">
                            <p className="text-sm text-warning">
                                Choose an image library folder first - downloaded card art is kept there.
                            </p>
                            <LibraryFolderSetting />
                        </div>
                    )}

                    <section className="flex flex-col gap-2">
                        <h3 className={`text-sm font-semibold ${textStyles.primary}`}>From an order</h3>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".xml"
                            onChange={handleXml}
                            className="hidden"
                        />
                        <div className="flex items-center gap-2">
                            <Button
                                size="sm"
                                radius="sm"
                                variant="ghost"
                                startContent={<FileUp className="w-4 h-4" />}
                                onPress={() => fileInputRef.current?.click()}
                            >
                                Choose XML file
                            </Button>
                            {orderName && (
                                <span className="text-xs opacity-60 truncate">
                                    {orderName} · {images.length} image{images.length === 1 ? "" : "s"}
                                </span>
                            )}
                        </div>

                        {images.length > FILTER_THRESHOLD && (
                            <Input
                                size="sm"
                                radius="sm"
                                variant="flat"
                                placeholder="Filter by name"
                                value={filter}
                                onValueChange={setFilter}
                            />
                        )}

                        {images.length > 0 && (
                            <ul className="flex flex-col max-h-64 overflow-y-auto rounded-lg border border-(--border)">
                                {visibleImages.map((image) => (
                                    <li key={image.id}>
                                        <button
                                            type="button"
                                            disabled={!libraryFolder || !!fetchingId}
                                            onClick={() => fetchImage(image.id, image.name)}
                                            className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-(--bg-hover) disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                        >
                                            <span className="truncate">{image.label}</span>
                                            {fetchingId === image.id && <Spinner size="sm" />}
                                        </button>
                                    </li>
                                ))}
                                {visibleImages.length === 0 && (
                                    <li className="px-3 py-2 text-sm opacity-60">Nothing matches.</li>
                                )}
                            </ul>
                        )}
                    </section>

                    <section className="flex flex-col gap-2">
                        <h3 className={`text-sm font-semibold ${textStyles.primary}`}>From a Drive link or id</h3>
                        <div className="flex items-start gap-2">
                            <Input
                                size="sm"
                                radius="sm"
                                variant="flat"
                                placeholder="https://drive.google.com/file/d/…  or the id"
                                value={reference}
                                onValueChange={setReference}
                                isInvalid={reference.trim() !== "" && !referenceId}
                                errorMessage="That is not a Drive link or id"
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" && referenceId) void fetchImage(referenceId, "Card");
                                }}
                            />
                            <Button
                                size="sm"
                                radius="sm"
                                color="success"
                                variant="ghost"
                                isDisabled={!referenceId || !libraryFolder || !!fetchingId}
                                isLoading={!!referenceId && fetchingId === referenceId}
                                startContent={fetchingId !== referenceId && <CloudDownload className="w-4 h-4" />}
                                onPress={() => referenceId && fetchImage(referenceId, "Card")}
                            >
                                Fetch
                            </Button>
                        </div>
                        <p className="text-xs opacity-60">
                            For any card image hosted on Google Drive: paste its share link or its file id.
                        </p>
                    </section>

                    {error && <p className="text-sm text-danger break-words">{error}</p>}
                </ModalBody>

                <ModalFooter>
                    <Button variant="light" radius="sm" onPress={onClose}>
                        Cancel
                    </Button>
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
}
