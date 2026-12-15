/** A tooltip's content: the control's name, then its key - and why it is off, when it is. */
export function Tip({ name, keys, note }: { name: string; keys?: string; note?: string }) {
    return (
        <span className="flex flex-col">
            <span className="flex items-center gap-2">
                {name}
                {keys && <span className="opacity-60">{keys}</span>}
            </span>
            {note && <span className="text-xs opacity-60">{note}</span>}
        </span>
    );
}
