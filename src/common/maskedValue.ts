// Characters some login scripts use to replace a password value before submit:
// ASTERISK, BULLET, BLACK CIRCLE, BULLET OPERATOR, MIDDLE DOT.
const MASK_CHARACTERS = new Set(["*", "•", "●", "∙", "·"]);

// True only when the value is non-empty and every character is a mask character.
// Values that merely contain mask characters alongside other text are not masked.
export function isMaskedValue(value: string | null | undefined): boolean {
    if (!value) return false;
    for (const c of value) {
        if (!MASK_CHARACTERS.has(c)) return false;
    }
    return true;
}
