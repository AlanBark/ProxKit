import { Link } from "react-router";
import { Box } from "../components/Box";
import { CardArtCanvas } from "../components/CardArt/CardArtCanvas";
import { CardArtSidebar } from "../components/CardArt/CardArtSidebar";
import { useCardArtAutosave } from "../hooks/useCardArtAutosave";
import { textStyles } from "../theme/classNames";
import { isTauri } from "../utils/platform";

function CardArtEditor() {
    const saveState = useCardArtAutosave();

    return (
        <div className="h-dvh flex gap-4 p-4">
            <CardArtSidebar saveState={saveState} />
            <div className="relative flex-1 min-w-0 rounded-xl border border-(--border) bg-black/30 overflow-hidden">
                <CardArtCanvas />
            </div>
        </div>
    );
}

/**
 * Card art: trace areas and lines over one card's artwork and save them as a
 * DXF sketch file for the cutter's pen.
 *
 * Desktop only. Projects name images by path and the file is saved through
 * the native dialog, neither of which the browser has.
 */
function CardArt() {
    if (!isTauri) {
        return (
            <div className="min-h-screen flex items-center justify-center p-6">
                <Box className="max-w-md text-center">
                    <p className={`text-lg font-medium ${textStyles.primary}`}>Card Art is in the desktop app</p>
                    <p className={`text-sm mt-2 ${textStyles.secondary}`}>
                        It works with files on your computer, which the browser cannot do.
                    </p>
                    <div className="flex justify-center gap-4 mt-4 text-sm">
                        <Link to="/download" className="text-primary hover:opacity-80">Get the desktop app</Link>
                        <Link to="/" className={`${textStyles.secondary} hover:opacity-80`}>Home</Link>
                    </div>
                </Box>
            </div>
        );
    }

    return <CardArtEditor />;
}

export default CardArt;
