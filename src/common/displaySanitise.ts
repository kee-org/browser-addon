// Display sanitiser for text shown to the user in passkey consent and network auth windows (PASSKEYS_PLAN 11.2,
// SI-9, F-19). Pure. Used by the background (context building) and by the dialogs (last check before display).
// Every page-supplied and server-supplied string goes through this. The dialogs also render text only (no v-html),
// so a character that remains is never interpreted as markup.

export const DISPLAY_LIMIT = 64;

// Code point ranges that never reach a dialog: C0 and C1 controls, ALM, LRM/RLM, and the bidi embedding,
// override and isolate controls (F-19, 11.2).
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

// Removes unsafe characters, then keeps at most `limit` code points (default DISPLAY_LIMIT). Non-strings give "".
export function sanitiseForDisplay(text: unknown, limit: number = DISPLAY_LIMIT): string {
    if (typeof text !== "string") return "";
    const kept = Array.from(text).filter(ch => !isUnsafeCodePoint(ch.codePointAt(0)));
    return kept.slice(0, limit).join("");
}
