/*
  Parser for Apple's Password Rules language (the `passwordrules` attribute), as used by
  quirks/password-rules.json in apple/password-manager-resources. Example:

      "minlength: 8; maxlength: 20; max-consecutive: 2; required: lower, upper; required: [-_.];"

  Grammar (from Apple's reference parser, tools/PasswordRulesParser, at the pinned commit):
    - Properties are separated by ';'. A property is `name: value`.
    - Names are case-insensitive. Unknown names are ignored.
    - `required` and `allowed` take a comma-separated list of character classes.
    - A character class is a named class (upper, lower, digit, special, ascii-printable, unicode)
      or a custom set in square brackets, e.g. `[!#$%]`.
    - Custom set rules: a '-' is literal at the start or end of the set (other hyphens are dropped,
      as Apple's parser does). A ']' that is part of the set is written as ']]' at the end of the set.
      Non-ASCII characters are dropped, because the spec only covers ASCII-printable characters.
    - `minlength`, `maxlength` and `max-consecutive` take non-negative integers.

  The parser is tolerant of whitespace and case, and of unknown names. It returns null for input it
  cannot use: a malformed property, a bad number, minlength > maxlength, an empty custom set, or no
  recognised properties at all.

  Types are plain data (no methods), so they can cross the postMessage / JSON boundaries.
*/

/** A named character class from the Password Rules language. */
export type NamedCharClass = "upper" | "lower" | "digit" | "special" | "ascii-printable" | "unicode";

/** A custom set such as `[!#$%]`. `custom` holds its literal characters in source order. */
export interface CustomCharClass {
    custom: string;
}

export type CharClass = NamedCharClass | CustomCharClass;

export interface PasswordRules {
    /** From `minlength`. Undefined when the rules do not set it. */
    minLength?: number;
    /** From `maxlength`. Undefined when the rules do not set it. */
    maxLength?: number;
    /** From `max-consecutive`. Undefined when the rules do not set it. */
    maxConsecutive?: number;
    /**
     * One entry per `required:` property, in source order. Each inner array is one requirement: the
     * password must contain at least one character from the union of its classes. So
     * `required: upper, lower` is one requirement, [["upper", "lower"]], and
     * `required: upper; required: lower` is two, [["upper"], ["lower"]].
     * This matches Apple's reference parser, which keeps one rule per property. Empty lists are not
     * stored.
     */
    required: CharClass[][];
    /**
     * Every class named in any `allowed:` property, flattened. Required classes are NOT added here;
     * use allowedCharSet, which applies the reference parser's rule that required classes are allowed
     * too, and that an empty allowed set means ascii-printable.
     */
    allowed: CharClass[];
}

const NAMED_CLASSES: ReadonlySet<string> = new Set<NamedCharClass>([
    "upper",
    "lower",
    "digit",
    "special",
    "ascii-printable",
    "unicode"
]);

const KNOWN_PROPERTIES: ReadonlySet<string> = new Set([
    "minlength",
    "maxlength",
    "max-consecutive",
    "required",
    "allowed"
]);

const ASCII_PRINTABLE_FIRST = 0x20;
const ASCII_PRINTABLE_LAST = 0x7e;

function asciiRange(first: number, last: number): string {
    let out = "";
    for (let code = first; code <= last; code++) out += String.fromCharCode(code);
    return out;
}

/**
 * The explicit characters of a class.
 *
 * - upper: A-Z; lower: a-z; digit: 0-9.
 * - special: every ASCII-printable character that is not a letter or digit, which is Apple's
 *   definition: space ! " # $ % & ' ( ) * + , - . / : ; < = > ? @ [ \ ] ^ _ ` { | } ~
 *   (taken from the switch in Apple's reference parser, which covers 0x20-0x2F, 0x3A-0x40,
 *   0x5B-0x60 and 0x7B-0x7E).
 * - ascii-printable: U+0020 to U+007E.
 * - unicode: returns '' (the empty string). It cannot be expanded. Callers must treat 'unicode' as
 *   "any character" and must not read '' as an empty set.
 * - custom: its literal characters (already stripped of brackets by the parser).
 */
export function expandCharClass(c: CharClass): string {
    if (typeof c !== "string") return c.custom;
    switch (c) {
        case "upper":
            return asciiRange(0x41, 0x5a);
        case "lower":
            return asciiRange(0x61, 0x7a);
        case "digit":
            return asciiRange(0x30, 0x39);
        case "special":
            return (
                asciiRange(0x20, 0x2f) + // space and !"#$%&'()*+,-./
                asciiRange(0x3a, 0x40) + // :;<=>?@
                asciiRange(0x5b, 0x60) + // [\]^_`
                asciiRange(0x7b, 0x7e) // {|}~
            );
        case "ascii-printable":
            return asciiRange(ASCII_PRINTABLE_FIRST, ASCII_PRINTABLE_LAST);
        case "unicode":
            return "";
        default:
            return "";
    }
}

/** Index of the ']' that closes the custom set opened at `open`, or -1 if it is never closed. */
function findSetEnd(text: string, open: number): number {
    for (let i = open + 1; i < text.length; i++) {
        // ']]' is a literal ']' followed by the closing bracket, so only a ']' not followed by ']' closes.
        if (text[i] === "]" && text[i + 1] !== "]") return i;
    }
    return -1;
}

/** Splits on `separator`, ignoring separators inside custom sets. Null if a set is never closed. */
function splitOutsideSets(text: string, separator: string): string[] | null {
    const parts: string[] = [];
    let start = 0;
    let i = 0;
    while (i < text.length) {
        if (text[i] === "[") {
            const end = findSetEnd(text, i);
            if (end < 0) return null;
            i = end + 1;
            continue;
        }
        if (text[i] === separator) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
        i++;
    }
    parts.push(text.slice(start));
    return parts;
}

/**
 * Parses a custom set whose item (already trimmed) is `[...]`. Returns null if the set is empty
 * once non-ASCII characters and misplaced hyphens are dropped.
 */
function parseCustomSet(item: string): CustomCharClass | null {
    if (!item.startsWith("[") || findSetEnd(item, 0) !== item.length - 1) return null;
    const content = item.slice(1, -1);
    const last = content.length - 1;
    let chars = "";
    for (let i = 0; i < content.length; i++) {
        const c = content[i];
        const code = c.charCodeAt(0);
        if (code < ASCII_PRINTABLE_FIRST || code > ASCII_PRINTABLE_LAST) continue;
        // A hyphen is literal only at the start or end of the set.
        if (c === "-" && i !== 0 && i !== last) continue;
        chars += c;
    }
    if (chars === "") return null;
    return { custom: chars };
}

/**
 * Parses a comma-separated class list (the value of one `required` or `allowed` property). Null means
 * the list is malformed. Unknown names and empty items are skipped.
 */
function parseClassList(value: string): CharClass[] | null {
    const items = splitOutsideSets(value, ",");
    if (!items) return null;
    const classes: CharClass[] = [];
    for (const rawItem of items) {
        const item = rawItem.trim();
        if (!item) continue;
        const parsed = parseClassItem(item);
        if (parsed === null) return null;
        if (parsed === undefined) continue;
        classes.push(parsed);
    }
    return classes;
}

/** Parses one class item from a `required`/`allowed` list. Null means the item is malformed. */
function parseClassItem(item: string): CharClass | null | undefined {
    if (item.startsWith("[")) return parseCustomSet(item);
    const name = item.toLowerCase();
    // Unknown class names are ignored (undefined), so future classes do not break parsing.
    return NAMED_CLASSES.has(name) ? (name as NamedCharClass) : undefined;
}

const INTEGER = /^\d+$/;

/**
 * Parses an Apple Password Rules string. Returns null when the text cannot be used. See the file
 * comment for the accepted syntax.
 */
export function parsePasswordRules(text: string): PasswordRules | null {
    if (typeof text !== "string") return null;
    const properties = splitOutsideSets(text, ";");
    if (!properties) return null;

    const rules: PasswordRules = { required: [], allowed: [] };
    let recognised = 0;

    for (const raw of properties) {
        const property = raw.trim();
        if (!property) continue;
        const colon = property.indexOf(":");
        if (colon < 0) return null;
        const name = property.slice(0, colon).trim().toLowerCase();
        const value = property.slice(colon + 1).trim();
        if (!name) return null;
        if (!KNOWN_PROPERTIES.has(name)) continue;
        recognised++;

        switch (name) {
            case "minlength":
            case "maxlength":
            case "max-consecutive": {
                if (!INTEGER.test(value)) return null;
                const n = Number(value);
                if (name === "minlength") rules.minLength = n;
                else if (name === "maxlength") rules.maxLength = n;
                else rules.maxConsecutive = n;
                break;
            }
            case "required": {
                // One property is one requirement, so its whole list becomes one group.
                const group = parseClassList(value);
                if (!group) return null;
                if (group.length > 0) rules.required.push(group);
                break;
            }
            case "allowed": {
                const list = parseClassList(value);
                if (!list) return null;
                rules.allowed.push(...list);
                break;
            }
        }
    }

    if (recognised === 0) return null;
    if (rules.minLength !== undefined && rules.maxLength !== undefined && rules.minLength > rules.maxLength) {
        return null;
    }
    return rules;
}

/** Longest passwordrules attribute value that is used. Longer values are ignored, not truncated. */
export const MAX_PASSWORD_RULES_LENGTH = 500;

/**
 * The page's passwordrules attribute value as it may be used: a string of 1 to 500 characters, or
 * undefined. Only ever parsed (with parsePasswordRules), never evaluated or put in HTML.
 */
export function passwordRulesAttribute(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    if (value.trim() === "" || value.length > MAX_PASSWORD_RULES_LENGTH) return undefined;
    return value;
}

/** True if any class is 'unicode' (any character). Such a class has no explicit character set. */
export function containsUnicode(classes: CharClass[]): boolean {
    return classes.includes("unicode");
}

/** The union of the given classes' explicit characters, in ASCII code point order, without repeats. */
function unionOf(classes: CharClass[]): string {
    const seen = new Set<string>();
    for (const c of classes) for (const ch of expandCharClass(c)) seen.add(ch);
    return [...seen].sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0)).join("");
}

/**
 * For each requirement in `rules.required`, the explicit characters of the union of its classes.
 * A generator satisfies a requirement by taking at least one character from its set.
 *
 * A requirement that includes 'unicode' is satisfied by any character, including non-ASCII ones.
 * Its explicit set is the union of its other classes, which may be empty. Check
 * containsUnicode(group) and treat the requirement as "any character" when it is true.
 */
export function requirementCharSets(rules: PasswordRules): string[] {
    return rules.required.map(group => unionOf(group));
}

/**
 * The explicit ASCII characters a generated password may use: the union of the allowed classes and
 * every required class, since a required character must also be allowed. If the union is empty
 * (no allowed and no required classes), this is ascii-printable, as in the reference parser.
 *
 * If containsUnicode(rules.allowed) is true, the password may also use any non-ASCII character.
 * This string does not include those, so a caller that wants them must add them separately.
 */
export function allowedCharSet(rules: PasswordRules): string {
    const classes = [...rules.allowed, ...rules.required.flat()];
    if (classes.length === 0) return expandCharClass("ascii-printable");
    return unionOf(classes);
}
