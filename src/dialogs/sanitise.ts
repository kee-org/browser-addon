// Display sanitiser for the passkey consent window (PASSKEYS_PLAN 11.2, SI-9, F-19). Pure.
// Every page-supplied and server-supplied string is passed through this before it is shown. The
// dialog also renders text only (no v-html), so a remaining character is never interpreted as markup.

export const DISPLAY_LIMIT = 64;

// Code point ranges that never reach the dialog: C0 and C1 controls, ALM, LRM/RLM, and the bidi
// embedding, override and isolate controls. Same list as the background copy in dialogContext.
const UNSAFE_RANGES: ReadonlyArray<readonly [number, number]> = [
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0x061c, 0x061c],
    [0x200e, 0x200f],
    [0x202a, 0x202e],
    [0x2066, 0x2069]
];

export function isUnsafeCodePoint(codePoint: number): boolean {
    return UNSAFE_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}

// Removes unsafe characters, then keeps at most `limit` code points. Non-strings give "".
export function sanitiseForDisplay(text: unknown, limit: number = DISPLAY_LIMIT): string {
    if (typeof text !== "string") return "";
    const kept = Array.from(text).filter(ch => !isUnsafeCodePoint(ch.codePointAt(0)));
    return kept.slice(0, limit).join("");
}
