/**
 * Settings that are the user's rather than the card's - their pen's width,
 * how closely to trace - kept between sessions in local storage.
 */

/** A number from the last session, if it is in range. */
export function savedNumber(key: string, min: number, max: number, fallback: number): number {
    try {
        const value = localStorage.getItem(key);
        const number = value === null ? NaN : Number(value);
        return number >= min && number <= max ? number : fallback;
    } catch {
        return fallback;
    }
}

/** A switch from the last session. */
export function savedFlag(key: string, fallback: boolean): boolean {
    try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : value === "true";
    } catch {
        return fallback;
    }
}

/** Keeps a setting for next session, if it can. */
export function keepSetting(key: string, value: number | boolean | string): void {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // Not kept for next time, then; this session still has it.
    }
}
