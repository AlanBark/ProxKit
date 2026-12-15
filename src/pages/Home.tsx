import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
    Button, ButtonGroup, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Input, Spinner,
} from "@heroui/react";
import {
    AlertTriangle, BookOpen, Download, EllipsisVertical, FolderOpen, Layers, PenTool, Pencil, Plus, Search,
    Settings, Trash2,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useAppSettingsStore } from "../stores/appSettingsStore";
import { useProjectFile } from "../hooks/useProjectFile";
import { useCardArtProject } from "../hooks/useCardArtProject";
import { listProjects, renamedProjectPath, resolveProjectsFolder } from "../utils/project/browse";
import { PROJECT_EXTENSION } from "../utils/project/format";
import { listCardArtProjects } from "../utils/cardArt/browse";
import { CARD_ART_EXTENSION } from "../utils/cardArt/format";
import {
    KIND_LABELS, filterShelf, shelfCounts, shelfItems, type ProjectKind, type ShelfFilter, type ShelfItem,
} from "../utils/project/shelf";
import { deleteFile, renameFile } from "../utils/library";
import { textStyles } from "../theme/classNames";
import { isTauri } from "../utils/platform";
import { AppSettingsModal } from "../components/Settings/AppSettingsModal";
import gitHubLogo from "../assets/github-mark-white.svg";

const EDITOR_ROUTE = "/print-and-cut";
const CARD_ART_ROUTE = "/card-art";
const GITHUB_URL = "https://github.com/AlanBark/proxy-print-and-cut";
/** Remembers the shelf's filter while the app is open, so coming back from an editor keeps it. */
const FILTER_KEY = "proxkit.home.filter";

const FILTERS: { key: ShelfFilter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "print", label: KIND_LABELS.print },
    { key: "cardArt", label: KIND_LABELS.cardArt },
];

const BRAND_STYLE = {
    backgroundImage: "linear-gradient(to right, var(--primary), var(--text-primary), var(--primary-hover))",
};

function formatWhen(ms: number): string {
    if (!ms) return "";
    return new Date(ms).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
    });
}

function describe(error: unknown, fallback: string): string {
    if (typeof error === "string") return error;
    if (error instanceof Error) return error.message;
    return fallback;
}

function savedFilter(): ShelfFilter {
    const value = sessionStorage.getItem(FILTER_KEY);
    return value === "print" || value === "cardArt" ? value : "all";
}

function emptyMessage(filter: ShelfFilter, query: string, total: number): string {
    if (total === 0) return "No projects yet. Start one above, or open a project file.";
    const searched = query.trim();
    if (searched) {
        return `Nothing called "${searched}"${filter === "all" ? "" : ` in ${KIND_LABELS[filter]}`}.`;
    }
    return filter === "cardArt" ? "No card art yet." : "No print and cut projects yet.";
}

function KindIcon({ kind, className }: { kind: ProjectKind; className?: string }) {
    return kind === "print" ? <Layers className={className} /> : <PenTool className={className} />;
}

/** Settings and the GitHub link, top right on both screens. */
function CornerLinks({ onOpenSettings }: { onOpenSettings: () => void }) {
    return (
        <div className="flex items-center gap-3">
            <button
                onClick={onOpenSettings}
                aria-label="Application settings"
                title="Application settings"
                className="cursor-pointer"
            >
                <Settings className="w-6 h-6 opacity-50 hover:opacity-100 transition" />
            </button>
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" title="ProxKit on GitHub">
                <img src={gitHubLogo} alt="GitHub" className="w-6 h-6 opacity-50 hover:opacity-100 transition" />
            </a>
        </div>
    );
}

/** A square button starting a new project with one of the tools. */
function ToolTile({ kind, isDisabled, onPress }: { kind: ProjectKind; isDisabled: boolean; onPress: () => void }) {
    return (
        <button
            type="button"
            onClick={onPress}
            disabled={isDisabled}
            className="group relative w-40 aspect-square flex flex-col items-center justify-center gap-3 p-3 rounded-xl border border-(--border) bg-(--bg-surface) text-center hover:border-primary hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-primary transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
            <span className="w-14 h-14 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                <KindIcon kind={kind} className="w-7 h-7" />
            </span>
            <span className={`text-sm font-semibold leading-tight text-balance ${textStyles.primary}`}>
                New {KIND_LABELS[kind]}
            </span>
            <Plus className="absolute top-2 right-2 w-4 h-4 opacity-40 group-hover:opacity-100 group-hover:text-primary transition" />
        </button>
    );
}

interface ProjectTileProps {
    item: ShelfItem;
    isBusy: boolean;
    isRenaming: boolean;
    onOpen: () => void;
    onStartRename: () => void;
    onRename: (name: string) => void;
    onCancelRename: () => void;
    onDelete: () => void;
}

function ProjectTile({
    item, isBusy, isRenaming, onOpen, onStartRename, onRename, onCancelRename, onDelete,
}: ProjectTileProps) {
    const caption = (
        <p className="text-xs opacity-50 truncate">
            {item.error ? "Could not be read" : `${item.summary} · ${formatWhen(item.modifiedMs)}`}
        </p>
    );

    return (
        <div className="group relative flex flex-col rounded-xl overflow-hidden border border-(--border) bg-(--bg-input) hover:border-primary transition-colors">
            <button
                type="button"
                onClick={onOpen}
                disabled={isBusy || !!item.error || isRenaming}
                title={item.error ?? item.path}
                className="flex flex-col text-left cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-primary"
            >
                <div className="relative w-full aspect-[63/88] overflow-hidden">
                    {item.error ? (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center">
                            <AlertTriangle className="w-8 h-8 text-danger opacity-70" />
                            <span className="text-xs text-danger">Unreadable</span>
                        </div>
                    ) : item.coverPath ? (
                        <img
                            src={convertFileSrc(item.coverPath, "asset")}
                            alt=""
                            className="absolute inset-0 w-full h-full object-cover"
                            loading="lazy"
                        />
                    ) : (
                        <div className="absolute inset-0 flex items-center justify-center">
                            <KindIcon kind={item.kind} className="w-8 h-8 opacity-25" />
                        </div>
                    )}
                    <span className="absolute top-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/60 text-white text-[11px] font-medium backdrop-blur-sm">
                        <KindIcon kind={item.kind} className="w-3 h-3" />
                        {KIND_LABELS[item.kind]}
                    </span>
                </div>

                {!isRenaming && (
                    <div className="w-full p-2 border-t border-(--border)">
                        <p className={`text-sm font-medium truncate ${textStyles.primary}`}>{item.name}</p>
                        {caption}
                    </div>
                )}
            </button>

            {/* Outside the button: an input inside one would open the project on every key. */}
            {isRenaming && (
                <div className="p-2 border-t border-(--border)">
                    <input
                        autoFocus
                        defaultValue={item.name}
                        aria-label={`New name for ${item.name}`}
                        onFocus={(e) => e.currentTarget.select()}
                        onBlur={(e) => onRename(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                            if (e.key === "Escape") onCancelRename();
                        }}
                        className="w-full bg-transparent text-sm font-medium outline-none border-b border-primary"
                    />
                    {caption}
                </div>
            )}

            <Dropdown placement="bottom-end">
                <DropdownTrigger>
                    <Button
                        isIconOnly
                        size="sm"
                        radius="sm"
                        variant="flat"
                        aria-label={`Actions for ${item.name}`}
                        className="absolute top-2 right-2 min-w-7 w-7 h-7 bg-black/60 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 transition"
                    >
                        <EllipsisVertical className="w-4 h-4" />
                    </Button>
                </DropdownTrigger>
                <DropdownMenu
                    aria-label="Project actions"
                    onAction={(key) => {
                        if (key === "rename") onStartRename();
                        else if (key === "delete") onDelete();
                    }}
                >
                    <DropdownItem key="rename" startContent={<Pencil className="w-4 h-4" />}>
                        Rename
                    </DropdownItem>
                    <DropdownItem
                        key="delete"
                        className="text-danger"
                        color="danger"
                        startContent={<Trash2 className="w-4 h-4" />}
                    >
                        Delete…
                    </DropdownItem>
                </DropdownMenu>
            </Dropdown>
        </div>
    );
}

/**
 * The desktop landing screen: ways to start, and the projects to pick up.
 *
 * Both kinds of project share one shelf, newest first, since what was worked
 * on last is what is usually wanted next. Filters narrow it to one kind and a
 * search finds one by name, so a long shelf never means scrolling past the
 * other kind to reach it.
 */
export function DesktopHome() {
    const navigate = useNavigate();
    const projectsFolder = useAppSettingsStore((state) => state.projectsFolder);
    const { startNewProject, openProjectFromPath, isBusy: isProjectBusy, status } = useProjectFile();
    const {
        startNew: startNewCardArt,
        openFromPath: openCardArtFromPath,
        isBusy: isCardArtBusy,
        error: cardArtError,
    } = useCardArtProject();
    const isBusy = isProjectBusy || isCardArtBusy;

    const [items, setItems] = useState<ShelfItem[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [filter, setFilter] = useState<ShelfFilter>(savedFilter);
    const [query, setQuery] = useState("");
    const [renaming, setRenaming] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [isAppSettingsOpen, setIsAppSettingsOpen] = useState(false);

    // Only the first load shows a spinner; refreshes after a rename or delete
    // swap the list in place rather than blanking it.
    const refresh = useCallback(async () => {
        try {
            const folder = await resolveProjectsFolder(projectsFolder);
            const [printAndCut, cardArt] = await Promise.all([
                listProjects(folder),
                listCardArtProjects(folder),
            ]);
            setItems(shelfItems(printAndCut, cardArt));
        } catch (error) {
            console.error("Could not list projects:", error);
            setItems([]);
        } finally {
            setIsLoading(false);
        }
    }, [projectsFolder]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const counts = useMemo(() => shelfCounts(items), [items]);
    const visible = useMemo(() => filterShelf(items, filter, query), [items, filter, query]);

    const chooseFilter = (next: ShelfFilter) => {
        setFilter(next);
        sessionStorage.setItem(FILTER_KEY, next);
    };

    const handleNew = (kind: ProjectKind) => {
        if (kind === "print") {
            startNewProject();
            navigate(EDITOR_ROUTE);
        } else {
            startNewCardArt();
            navigate(CARD_ART_ROUTE);
        }
    };

    const openPath = async (kind: ProjectKind, path: string) => {
        if (kind === "cardArt") {
            if (await openCardArtFromPath(path)) navigate(CARD_ART_ROUTE);
        } else if (await openProjectFromPath(path)) {
            navigate(EDITOR_ROUTE);
        }
    };

    /** Either kind of project, told apart by extension. */
    const handleOpenFromDisk = async () => {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const selected = await open({
            multiple: false,
            title: "Open Project",
            filters: [{ name: "ProxKit Project", extensions: [PROJECT_EXTENSION, CARD_ART_EXTENSION] }],
            defaultPath: await resolveProjectsFolder(projectsFolder),
        });
        if (typeof selected !== "string") return;
        await openPath(selected.toLowerCase().endsWith(`.${CARD_ART_EXTENSION}`) ? "cardArt" : "print", selected);
    };

    const handleRename = async (item: ShelfItem, name: string) => {
        setRenaming(null);
        setActionError(null);
        const trimmed = name.trim();
        if (!trimmed || trimmed === item.name) return;

        try {
            await renameFile(item.path, await renamedProjectPath(item.path, trimmed));
            await refresh();
        } catch (error) {
            setActionError(describe(error, "Could not rename the project"));
        }
    };

    const handleDelete = async (item: ShelfItem) => {
        setActionError(null);
        try {
            const { ask } = await import("@tauri-apps/plugin-dialog");
            const confirmed = await ask(
                `Delete "${item.name}"? Its file is removed from your computer. The card images it uses are kept.`,
                { title: "Delete project", kind: "warning", okLabel: "Delete", cancelLabel: "Keep it" }
            );
            if (!confirmed) return;
            await deleteFile(item.path);
            await refresh();
        } catch (error) {
            setActionError(describe(error, "Could not delete the project"));
        }
    };

    const errorMessage = actionError ?? (status?.kind === "error" ? status.message : null) ?? cardArtError;

    return (
        <div className="min-h-screen flex flex-col">
            <header className="w-full max-w-6xl mx-auto px-6 pt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                <div>
                    <h1 className="text-3xl font-bold bg-clip-text text-transparent" style={BRAND_STYLE}>
                        ProxKit
                    </h1>
                    <p className={`text-sm ${textStyles.secondary}`}>Tools for proxy card creation and printing</p>
                </div>
                <nav className="ml-auto flex items-center gap-2">
                    <Button
                        size="sm"
                        radius="sm"
                        variant="flat"
                        startContent={<FolderOpen className="w-4 h-4" />}
                        isDisabled={isBusy}
                        onPress={handleOpenFromDisk}
                    >
                        Open file…
                    </Button>
                    <Link
                        to="/docs"
                        className={`flex items-center gap-1 px-3 h-8 rounded-md text-sm opacity-70 hover:opacity-100 transition ${textStyles.secondary}`}
                    >
                        <BookOpen className="w-4 h-4" />
                        Docs
                    </Link>
                    <span className="ml-2">
                        <CornerLinks onOpenSettings={() => setIsAppSettingsOpen(true)} />
                    </span>
                </nav>
            </header>

            <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-8 flex flex-col gap-10">
                {errorMessage && <p className="text-sm text-danger break-words">{errorMessage}</p>}

                <section className="flex flex-col gap-3" aria-labelledby="home-tools">
                    <h2 id="home-tools" className={`text-xs font-semibold uppercase tracking-wider ${textStyles.secondary}`}>
                        Tools
                    </h2>
                    <div className="flex flex-wrap gap-4">
                        <ToolTile kind="print" isDisabled={isBusy} onPress={() => handleNew("print")} />
                        <ToolTile kind="cardArt" isDisabled={isBusy} onPress={() => handleNew("cardArt")} />
                    </div>
                </section>

                <section className="flex flex-col gap-4" aria-labelledby="home-projects">
                    <div className="flex flex-wrap items-center gap-3">
                        <h2 id="home-projects" className={`text-xs font-semibold uppercase tracking-wider ${textStyles.secondary}`}>
                            Projects
                        </h2>
                        <ButtonGroup size="sm" radius="sm" role="group" aria-label="Show">
                            {FILTERS.map(({ key, label }) => (
                                <Button
                                    key={key}
                                    variant={filter === key ? "solid" : "flat"}
                                    color={filter === key ? "primary" : "default"}
                                    aria-pressed={filter === key}
                                    onPress={() => chooseFilter(key)}
                                >
                                    {label}
                                    <span className="opacity-70">{counts[key]}</span>
                                </Button>
                            ))}
                        </ButtonGroup>
                        <Input
                            size="sm"
                            radius="sm"
                            variant="flat"
                            aria-label="Search projects"
                            placeholder="Search"
                            startContent={<Search className="w-4 h-4 opacity-50 shrink-0" />}
                            isClearable
                            value={query}
                            onValueChange={setQuery}
                            className="w-full sm:w-64 sm:ml-auto"
                        />
                    </div>

                    {isLoading ? (
                        <div className="flex justify-center py-12">
                            <Spinner />
                        </div>
                    ) : visible.length === 0 ? (
                        <p className={`py-12 text-center text-sm ${textStyles.muted}`}>
                            {emptyMessage(filter, query, items.length)}
                        </p>
                    ) : (
                        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
                            {visible.map((item) => (
                                <ProjectTile
                                    key={item.path}
                                    item={item}
                                    isBusy={isBusy}
                                    isRenaming={renaming === item.path}
                                    onOpen={() => {
                                        if (!item.error) void openPath(item.kind, item.path);
                                    }}
                                    onStartRename={() => setRenaming(item.path)}
                                    onRename={(name) => handleRename(item, name)}
                                    onCancelRename={() => setRenaming(null)}
                                    onDelete={() => handleDelete(item)}
                                />
                            ))}
                        </div>
                    )}
                </section>
            </main>

            <footer className="pb-4 text-center">
                <p className={`${textStyles.muted} text-xs opacity-50`}>© {new Date().getFullYear()} Alec Parkes</p>
            </footer>

            <AppSettingsModal isOpen={isAppSettingsOpen} onClose={() => setIsAppSettingsOpen(false)} />
        </div>
    );
}

/**
 * The browser's landing screen. With no filesystem there are no projects to
 * list, so it offers the one way in instead - the same screen, without a
 * concept it cannot support.
 */
function WebHome() {
    const [isAppSettingsOpen, setIsAppSettingsOpen] = useState(false);

    return (
        <div className="min-h-screen p-6 flex flex-col gap-8">
            <div className="absolute top-6 right-6">
                <CornerLinks onOpenSettings={() => setIsAppSettingsOpen(true)} />
            </div>

            <header className="text-center pt-8 space-y-3">
                <h1 className="text-5xl md:text-6xl font-bold bg-clip-text text-transparent" style={BRAND_STYLE}>
                    ProxKit
                </h1>
                <p className={`${textStyles.secondary} text-base md:text-lg`}>
                    Tools for proxy card creation and printing
                </p>
            </header>

            <main className="flex-1 w-full max-w-6xl mx-auto">
                <Link
                    to={EDITOR_ROUTE}
                    className="group block max-w-md mx-auto px-8 py-6 bg-(--bg-surface) backdrop-blur-sm rounded-xl border border-(--border) hover:bg-(--bg-hover) hover:border-(--border-hover) transition-all text-center"
                >
                    <span className="text-xl font-medium text-(--text-primary) group-hover:text-(--primary) transition-colors">
                        Print and Cut
                    </span>
                    <span className={`${textStyles.muted} block text-sm mt-1`}>
                        File generation for Silhouette cutting machines
                    </span>
                </Link>
            </main>

            <footer className="flex flex-col items-center gap-3 pb-4">
                <nav className="flex items-center gap-4 text-sm">
                    <Link
                        to="/download"
                        className={`flex items-center gap-1 hover:opacity-100 opacity-70 transition ${textStyles.secondary}`}
                    >
                        <Download className="w-4 h-4" />
                        Get the desktop app
                    </Link>
                    <Link to="/docs" className={`hover:opacity-100 opacity-70 transition ${textStyles.secondary}`}>
                        Documentation
                    </Link>
                </nav>
                <p className={`${textStyles.muted} text-xs opacity-50`}>
                    © {new Date().getFullYear()} Alec Parkes
                </p>
            </footer>

            <AppSettingsModal isOpen={isAppSettingsOpen} onClose={() => setIsAppSettingsOpen(false)} />
        </div>
    );
}

function Home() {
    return isTauri ? <DesktopHome /> : <WebHome />;
}

export default Home;
