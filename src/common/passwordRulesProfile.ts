/*
  Turns parsed site password rules (src/common/passwordRules.ts) into a CustomPasswordProfile for
  KeePassRPC's GeneratePasswordFromProfile. Kee does not generate the password itself: the server
  generates it with KeePass's generator, so the password is backed up by the server like any other.

  Pure functions only, so this file can be unit tested and imported from anywhere.

  Characters: we never emit non-ASCII characters. A `unicode` class (in `allowed:` or `required:`)
  is treated as ASCII printable, which is a superset of every ASCII class and custom set, so the
  generated password still satisfies the rules.

  Required sets: a `required:` property is one requirement in Apple's syntax, and a comma list in one
  property can mean "any one of" or "each of". To satisfy both readings, every class is emitted as its
  own required set (`required: upper, lower` gives two sets). Only when that would need more sets
  than the length does this fall back to one set per requirement (the union of its classes).
*/
import { allowedCharSet, containsUnicode, expandCharClass, requirementCharSets } from "./passwordRules";
import type { CharClass, PasswordRules } from "./passwordRules";
import type { CustomPasswordProfile } from "./model/KPRPCDTOs";

export const DEFAULT_PREFERRED_LENGTH = 20;

// Value of the generator's synthetic "Suitable for <host>" profile. Real profile names come from
// the password manager and cannot contain a control character, so this never clashes with one.
export const SITE_RULES_PROFILE = "\u0001site-rules";

// The site-rules entry as stored in KeeState (plain data, sent to the UI).
export interface GeneratorSiteRules {
    host: string;
    summary: PasswordRulesSummary;
}
// Limits enforced by KeePassRPC's CustomPasswordProfile.Prepare.
export const PROFILE_MIN_LENGTH = 1;
export const PROFILE_MAX_LENGTH = 256;

const ASCII_PRINTABLE = expandCharClass("ascii-printable");

export interface ProfileOptions {
    /** Length to use when the rules allow it. Defaults to DEFAULT_PREFERRED_LENGTH. */
    preferredLength?: number;
}

/** What the generator UI shows about a site's rules. Plain data, so it can cross messages. */
export interface PasswordRulesSummary {
    /** The length the generated password will have. */
    length: number;
    minLength?: number;
    maxLength?: number;
    /** Longest allowed run of identical characters. 0 means no limit. */
    maxConsecutive: number;
    /** One entry per requirement, e.g. "upper or lower". Custom sets are shown as their characters. */
    required: string[];
    /** The symbols the generator may use (every allowed character that is not a letter or digit). */
    symbols: string;
}

/** Clamps to [lo, hi] after rounding. Infinity goes to the nearest bound and NaN to lo. */
function clampInt(n: number, lo: number, hi: number): number {
    if (!Number.isFinite(n)) return n > 0 ? hi : lo;
    return Math.min(Math.max(Math.round(n), lo), hi);
}

/** The password length: the preferred length, moved into the rules' range and the server's range. */
export function lengthFromRules(rules: PasswordRules, preferredLength: number = DEFAULT_PREFERRED_LENGTH): number {
    const lo = clampInt(rules.minLength ?? PROFILE_MIN_LENGTH, PROFILE_MIN_LENGTH, PROFILE_MAX_LENGTH);
    const hi = clampInt(rules.maxLength ?? PROFILE_MAX_LENGTH, PROFILE_MIN_LENGTH, PROFILE_MAX_LENGTH);
    const preferred = clampInt(preferredLength, PROFILE_MIN_LENGTH, PROFILE_MAX_LENGTH);
    return Math.min(Math.max(preferred, lo), Math.max(hi, lo));
}

/** The characters the password may use. Non-ASCII is never added: see the file comment. */
function allowedCharsFromRules(rules: PasswordRules): string {
    if (containsUnicode(rules.allowed)) return ASCII_PRINTABLE;
    return allowedCharSet(rules) || ASCII_PRINTABLE;
}

/** The characters of `set` that are in `allowed`, in their original order, without repeats. */
function intersect(set: string, allowed: string): string {
    let out = "";
    for (const ch of set) if (allowed.includes(ch) && !out.includes(ch)) out += ch;
    return out;
}

/** Adds each non-empty set once, keeping the first occurrence's order. */
function distinctNonEmpty(sets: string[]): string[] {
    const out: string[] = [];
    for (const set of sets) if (set && !out.includes(set)) out.push(set);
    return out;
}

/** One required set per class of every requirement. Satisfies both readings of a comma list. */
function perClassSets(rules: PasswordRules, allowed: string): string[] {
    const sets: string[] = [];
    for (const group of rules.required) {
        for (const c of group) sets.push(intersect(expandCharClass(c), allowed));
    }
    return distinctNonEmpty(sets);
}

/** One required set per requirement (the union of its classes), as Apple's own parser reads them. */
function perRequirementSets(rules: PasswordRules, allowed: string): string[] {
    return distinctNonEmpty(requirementCharSets(rules).map(set => intersect(set, allowed)));
}

/**
 * The repeat limit for the profile. Apple's max-consecutive is the same as the server's
 * maxConsecutiveRepeats (N = no character more than N times in a row). A limit of the length or
 * more has no effect, so it is sent as 0.
 */
function repeatsFromRules(rules: PasswordRules, length: number): number {
    const repeats = clampInt(rules.maxConsecutive ?? 0, 0, PROFILE_MAX_LENGTH);
    return repeats >= length ? 0 : repeats;
}

/** Builds the profile sent to GeneratePasswordFromProfile for a site's parsed rules. */
export function profileFromRules(rules: PasswordRules, options: ProfileOptions = {}): CustomPasswordProfile {
    const length = lengthFromRules(rules, options.preferredLength ?? DEFAULT_PREFERRED_LENGTH);
    const allowedChars = allowedCharsFromRules(rules);
    let requiredCharSets = perClassSets(rules, allowedChars);
    if (requiredCharSets.length > length) requiredCharSets = perRequirementSets(rules, allowedChars);
    return {
        length,
        allowedChars,
        requiredCharSets,
        maxConsecutiveRepeats: repeatsFromRules(rules, length),
        excludeLookAlike: false,
        noRepeatingCharacters: false
    };
}

function classLabel(c: CharClass): string {
    return typeof c === "string" ? c : c.custom;
}

/** Summary of the rules for the generator UI. Uses the same length and symbols as the profile. */
export function summarizePasswordRules(rules: PasswordRules, options: ProfileOptions = {}): PasswordRulesSummary {
    const profile = profileFromRules(rules, options);
    const safeInt = (n: number): number | undefined => (Number.isSafeInteger(n) ? n : undefined);
    return {
        length: profile.length,
        minLength: rules.minLength === undefined ? undefined : safeInt(rules.minLength),
        maxLength: rules.maxLength === undefined ? undefined : safeInt(rules.maxLength),
        maxConsecutive: profile.maxConsecutiveRepeats,
        required: rules.required.map(group => group.map(classLabel).join(" or ")),
        symbols: profile.allowedChars.replace(/[A-Za-z0-9]/g, "")
    };
}
