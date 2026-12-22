// Validators for option bags and hints that cross from the page (via the MAIN script) into the
// extension. Pure: no browser APIs.
//
// Each validator is total. It takes `unknown`, reads every property at most once through its own
// data descriptor (so getters, Proxies and prototype tricks cannot change what is read), builds a
// fresh plain object, and returns it only when every field has the exact type and size from 6.2 and
// 6.4. Otherwise it returns null (the caller falls through). Unknown and missing keys are refused.

import {
    ALGS_MAX_ENTRIES,
    CHALLENGE_MAX_BYTES,
    CREDENTIAL_ID_MAX_BYTES,
    CREDENTIAL_ID_MIN_BYTES,
    DISPLAY_STRING_MAX_CHARS,
    HINT_DOC_ORIGIN_MAX_CHARS,
    LIST_MAX_ENTRIES,
    MAX_OBJECT_KEYS,
    SCHEMA_STRING_MAX_CHARS,
    USER_ID_MAX_BYTES,
    USER_ID_MIN_BYTES
} from "./constants";
import { base64urlDecode } from "./base64url";

export interface PlainCreateOptions {
    rpIdRequested: string | null;
    rpName: string;
    userId: string;
    userName: string;
    userDisplayName: string;
    challenge: string;
    algs: number[];
    timeoutMs: number | null;
    excludeIds: string[];
    attestation: string | null;
    attachment: string | null;
    residentKey: string | null;
    requireResidentKey: boolean | null;
    userVerification: string | null;
    credProps: boolean;
    unsupportedExtensions: boolean;
    hasSignal: boolean;
    // "conditional" for an auto-upgrade create (F4), null otherwise. Other values are never passed on.
    mediation: string | null;
}

export interface PlainGetOptions {
    rpIdRequested: string | null;
    challenge: string;
    timeoutMs: number | null;
    allowIds: string[];
    userVerification: string | null;
    mediation: string | null;
    unsupportedExtensions: boolean;
    hasSignal: boolean;
}

export interface PlainHints {
    docOrigin: string;
    secure: boolean;
    activation: boolean | null;
    focused: boolean;
    visible: boolean;
    isTop: boolean;
    prerendering: boolean;
}

const CREATE_KEYS = [
    "rpIdRequested", "rpName", "userId", "userName", "userDisplayName", "challenge", "algs", "timeoutMs",
    "excludeIds", "attestation", "attachment", "residentKey", "requireResidentKey", "userVerification",
    "credProps", "unsupportedExtensions", "hasSignal"
];
// Optional for create: a page that omits mediation sends no key, which reads as null.
const CREATE_OPTIONAL_KEYS = ["mediation"];
const GET_KEYS = [
    "rpIdRequested", "challenge", "timeoutMs", "allowIds", "userVerification", "mediation",
    "unsupportedExtensions", "hasSignal"
];
const HINT_KEYS = ["docOrigin", "secure", "activation", "focused", "visible", "isTop", "prerendering"];

const INT_MIN = -0x80000000;
const INT_MAX = 0x7fffffff;

// ---- generic readers ---------------------------------------------------------------------------

// Reads an own data property once. Accessors and missing properties give { ok: false }. Enumerability
// is required for bag keys; array indices are enumerable too, while `length` is not and is accepted.
function readDataProperty(source: object, key: string): { ok: true; value: unknown } | { ok: false } {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor || !("value" in descriptor)) return { ok: false };
    if (key !== "length" && !descriptor.enumerable) return { ok: false };
    return { ok: true, value: descriptor.value };
}

// Returns a fresh null-prototype copy of a plain object whose own enumerable keys are exactly a subset
// of `allowed` and whose values are data properties. Returns null for anything else. Never throws.
export function readPlainObject(value: unknown, allowed: readonly string[]): Record<string, unknown> | null {
    try {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) return null;
        const keys = Reflect.ownKeys(value);
        if (keys.length > MAX_OBJECT_KEYS) return null;
        const out: Record<string, unknown> = Object.create(null);
        for (const key of keys) {
            if (typeof key !== "string" || !allowed.includes(key)) return null;
            const read = readDataProperty(value, key);
            if (!read.ok) return null;
            out[key] = read.value;
        }
        return out;
    } catch {
        return null;
    }
}

// Returns a copy of a plain array of at most `max` data elements, or null (holes, accessors, extra
// own properties, foreign prototypes and oversize arrays are all refused).
// Lists longer than `max` are refused (null), never cut down to `max` entries: truncating would change the RP's
// semantics, so the call falls through instead (spec 12.2).
export function readPlainArray(value: unknown, max: number): unknown[] | null {
    try {
        if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
        const length = readDataProperty(value, "length");
        if (!length.ok || typeof length.value !== "number") return null;
        const count = length.value;
        if (!Number.isInteger(count) || count < 0 || count > max) return null;
        const out: unknown[] = [];
        for (let i = 0; i < count; i++) {
            const read = readDataProperty(value, String(i));
            if (!read.ok) return null;
            out.push(read.value);
        }
        if (Reflect.ownKeys(value).length !== count + 1) return null;
        return out;
    } catch {
        return null;
    }
}

export function allDefined<T extends object>(fields: T): T | null {
    return Object.values(fields).every(v => v !== undefined) ? fields : null;
}

export const strOf = (v: unknown, max: number): string | undefined =>
    typeof v === "string" && v.length <= max ? v : undefined;

export const nullableStrOf = (v: unknown, max: number): string | null | undefined =>
    v === null ? null : strOf(v, max);

export const boolOf = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

export const nullableBoolOf = (v: unknown): boolean | null | undefined => (v === null ? null : boolOf(v));

export const intOf = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;

export const nullableIntOf = (v: unknown, min: number, max: number): number | null | undefined =>
    v === null ? null : intOf(v, min, max);

export const base64urlOf = (v: unknown, minBytes: number, maxBytes: number): string | undefined =>
    base64urlDecode(v, minBytes, maxBytes) === null ? undefined : (v as string);

export function listOf<T>(v: unknown, max: number, item: (x: unknown) => T | undefined): T[] | undefined {
    const values = readPlainArray(v, max);
    if (!values) return undefined;
    const out: T[] = [];
    for (const x of values) {
        const parsed = item(x);
        if (parsed === undefined) return undefined;
        out.push(parsed);
    }
    return out;
}

export function hasEveryKey(object: Record<string, unknown>, keys: readonly string[]): boolean {
    return keys.every(key => Object.prototype.hasOwnProperty.call(object, key));
}

// ---- option bags ---------------------------------------------------------------------------------

const rpIdInput = (v: unknown) => nullableStrOf(v, SCHEMA_STRING_MAX_CHARS);
const displayString = (v: unknown) => strOf(v, DISPLAY_STRING_MAX_CHARS);
const userIdOf = (v: unknown) => base64urlOf(v, USER_ID_MIN_BYTES, USER_ID_MAX_BYTES);
const challengeOf = (v: unknown) => base64urlOf(v, 1, CHALLENGE_MAX_BYTES);
const credentialIdOf = (v: unknown) => base64urlOf(v, CREDENTIAL_ID_MIN_BYTES, CREDENTIAL_ID_MAX_BYTES);
const shortStringOf = (v: unknown) => nullableStrOf(v, 64);
const timeoutOf = (v: unknown) => nullableIntOf(v, 0, INT_MAX);
const algOf = (v: unknown) => intOf(v, INT_MIN, INT_MAX);

function readCreateFields(o: Record<string, unknown>): PlainCreateOptions | null {
    if (!hasEveryKey(o, CREATE_KEYS)) return null;
    return allDefined<PlainCreateOptions>({
        rpIdRequested: rpIdInput(o.rpIdRequested),
        rpName: displayString(o.rpName),
        userId: userIdOf(o.userId),
        userName: displayString(o.userName),
        userDisplayName: displayString(o.userDisplayName),
        challenge: challengeOf(o.challenge),
        algs: listOf(o.algs, ALGS_MAX_ENTRIES, algOf),
        timeoutMs: timeoutOf(o.timeoutMs),
        excludeIds: listOf(o.excludeIds, LIST_MAX_ENTRIES, credentialIdOf),
        attestation: shortStringOf(o.attestation),
        attachment: shortStringOf(o.attachment),
        residentKey: shortStringOf(o.residentKey),
        requireResidentKey: nullableBoolOf(o.requireResidentKey),
        userVerification: shortStringOf(o.userVerification),
        credProps: boolOf(o.credProps),
        unsupportedExtensions: boolOf(o.unsupportedExtensions),
        hasSignal: boolOf(o.hasSignal),
        mediation: o.mediation === undefined ? null : shortStringOf(o.mediation)
    });
}

export function parseCreateOptions(value: unknown): PlainCreateOptions | null {
    const o = readPlainObject(value, [...CREATE_KEYS, ...CREATE_OPTIONAL_KEYS]);
    return o ? readCreateFields(o) : null;
}

function readGetFields(o: Record<string, unknown>): PlainGetOptions | null {
    if (!hasEveryKey(o, GET_KEYS)) return null;
    return allDefined<PlainGetOptions>({
        rpIdRequested: rpIdInput(o.rpIdRequested),
        challenge: challengeOf(o.challenge),
        timeoutMs: timeoutOf(o.timeoutMs),
        allowIds: listOf(o.allowIds, LIST_MAX_ENTRIES, credentialIdOf),
        userVerification: shortStringOf(o.userVerification),
        mediation: shortStringOf(o.mediation),
        unsupportedExtensions: boolOf(o.unsupportedExtensions),
        hasSignal: boolOf(o.hasSignal)
    });
}

export function parseGetOptions(value: unknown): PlainGetOptions | null {
    const o = readPlainObject(value, GET_KEYS);
    return o ? readGetFields(o) : null;
}

// ---- hints (6.4) ---------------------------------------------------------------------------------

export function parseHints(value: unknown): PlainHints | null {
    const o = readPlainObject(value, HINT_KEYS);
    if (!o || !hasEveryKey(o, HINT_KEYS)) return null;
    return allDefined<PlainHints>({
        docOrigin: strOf(o.docOrigin, HINT_DOC_ORIGIN_MAX_CHARS),
        secure: boolOf(o.secure),
        activation: nullableBoolOf(o.activation),
        focused: boolOf(o.focused),
        visible: boolOf(o.visible),
        isTop: boolOf(o.isTop),
        prerendering: boolOf(o.prerendering)
    });
}
