// Copies a page's create/get options into fresh plain data (PASSKEYS_PLAN 12.2, 7.4). Every property is read
// once with a plain [[Get]] (arrays: length once, then each index through its own data descriptor). Buffers
// are accepted only when they are real ArrayBuffers or views over one, detected with the captured brand
// getters, and their bytes are copied synchronously. The result is checked by the shared optionsSchema
// parsers before it is used. Doubt means null, which means fall through. Nothing here throws.
import { base64urlEncode } from "../base64url";
import { CHALLENGE_MAX_BYTES, CREDENTIAL_ID_MAX_BYTES, CREDENTIAL_ID_MIN_BYTES, DISPLAY_STRING_MAX_CHARS, LIST_MAX_ENTRIES, ALGS_MAX_ENTRIES, SIGNAL_IDS_MAX, USER_ID_MAX_BYTES, USER_ID_MIN_BYTES } from "../constants";
import { parseCreateOptions, parseGetOptions, type PlainCreateOptions, type PlainGetOptions } from "../optionsSchema";
import type { SignalMessage } from "../messages";
import type { Intrinsics } from "./intrinsics";

export interface Extracted<T> {
    options: T;
    // The page's AbortSignal, kept only for addEventListener("abort"), or null.
    signal: object | null;
}

// Extension inputs that Kee does not implement. A truthy value for any of them means fall through (2).
const FUNCTIONAL_EXTENSIONS = ["largeBlob", "prf", "hmacCreateSecret", "credBlob", "minPinLength", "devicePubKey", "appid", "appidExclude"];
// Members of CredentialCreationOptions and CredentialRequestOptions that Kee does not handle.
const OTHER_CREDENTIAL_TYPES = ["password", "federated", "identity", "otp", "digital"];

const MAX_DISPLAY = DISPLAY_STRING_MAX_CHARS;

type Draft = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, any> {
    return typeof value === "object" && value !== null;
}

function orNull(value: unknown): unknown {
    return value === undefined ? null : value;
}

function containsString(list: readonly string[], value: string): boolean {
    for (let i = 0; i < list.length; i++) {
        if (list[i] === value) return true;
    }
    return false;
}

// ---- buffers ------------------------------------------------------------------------------------

function attempt<T>(fn: () => T): { ok: true; value: T } | { ok: false } {
    try {
        return { ok: true, value: fn() };
    } catch {
        return { ok: false };
    }
}

// Copies `length` bytes starting at `offset` of an ArrayBuffer, element by element. Returns null when the
// window is larger than `max`. Only the typed array constructor is used, so no page code runs.
function copyWindow(I: Intrinsics, buffer: unknown, offset: number, length: number, max: number): Uint8Array | null {
    if (length > max) return null;
    const out = new I.Uint8Array(length);
    if (length === 0) return out;
    const view = new I.Uint8Array(buffer as ArrayBuffer, offset, length);
    for (let i = 0; i < length; i++) out[i] = view[i];
    return out;
}

function copyViewOf(I: Intrinsics, buffer: unknown, offset: number, length: number, max: number): Uint8Array | null {
    // SharedArrayBuffer and any other non-ArrayBuffer backing store fall through.
    const isPlain = attempt(() => I.arrayBufferByteLength(buffer));
    return isPlain.ok ? copyWindow(I, buffer, offset, length, max) : null;
}

// Returns a private copy of the bytes of a BufferSource, or null for anything else (7.4, 12.2).
export function copyBufferSource(I: Intrinsics, value: unknown, max: number): Uint8Array | null {
    const plain = attempt(() => I.arrayBufferByteLength(value));
    if (plain.ok) return copyWindow(I, value, 0, plain.value, max);
    const typed = attempt(() => I.typedArrayBuffer(value));
    if (typed.ok) return copyViewOf(I, typed.value, I.typedArrayByteOffset(value), I.typedArrayByteLength(value), max);
    const view = attempt(() => I.dataViewBuffer(value));
    if (view.ok) return copyViewOf(I, view.value, I.dataViewByteOffset(value), I.dataViewByteLength(value), max);
    return null;
}

// Base64url of a BufferSource whose length lies in [min, max], or null.
function encodedBytes(I: Intrinsics, value: unknown, min: number, max: number): string | null {
    const bytes = copyBufferSource(I, value, max);
    if (!bytes || bytes.length < min) return null;
    return base64urlEncode(bytes);
}

// ---- small readers (each reads its property once) -------------------------------------------------

function displayText(I: Intrinsics, value: unknown): string | null {
    if (typeof value !== "string") return null;
    return value.length > MAX_DISPLAY ? I.stringSlice(value, MAX_DISPLAY) : value;
}

// Reads a page array of at most `max` entries: the length once, then each index as a data property.
// Holes, accessors, extra non-index properties and oversize arrays are refused. An over-cap list falls through
// rather than being truncated, because truncating would change the RP's semantics (spec 12.2).
function readList(I: Intrinsics, value: unknown, max: number): unknown[] | null {
    if (value === undefined || value === null) return [];
    if (!I.isArray(value)) return null;
    const length = (value as any).length;
    if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > max) return null;
    const out: unknown[] = [];
    for (let i = 0; i < length; i++) {
        const desc = I.getOwnPropertyDescriptor(value as object, String(i));
        if (!desc || !("value" in desc)) return null;
        out[i] = desc.value;
    }
    return out;
}

function readIds(I: Intrinsics, list: unknown, max: number): string[] | null {
    const entries = readList(I, list, max);
    if (!entries) return null;
    const ids: string[] = [];
    for (const entry of entries) {
        if (!isObject(entry)) return null;
        const id = encodedBytes(I, entry.id, CREDENTIAL_ID_MIN_BYTES, CREDENTIAL_ID_MAX_BYTES);
        if (id === null) return null;
        ids[ids.length] = id;
    }
    return ids;
}

function readAlgs(I: Intrinsics, list: unknown): number[] | null {
    const entries = readList(I, list, ALGS_MAX_ENTRIES);
    return entries ? readAlgEntries(entries) : null;
}

// Each entry must be an object; only its alg is kept. Non-numbers are rejected by the schema parser.
function readAlgEntries(entries: unknown[]): number[] | null {
    const algs: number[] = [];
    for (const entry of entries) {
        if (!isObject(entry)) return null;
        algs[algs.length] = entry.alg as number;
    }
    return algs;
}

// Reads the signal once. Returns { hasSignal, signal } or null when the signal is aborted or not a signal.
function readSignal(I: Intrinsics, options: Record<string, any>): { hasSignal: boolean; signal: object | null } | null {
    const signal = options.signal;
    if (signal === undefined || signal === null) return { hasSignal: false, signal: null };
    const aborted = attempt(() => I.signalAborted(signal));
    if (!aborted.ok || aborted.value) return null;
    return { hasSignal: true, signal };
}

// True when any member Kee does not implement is present. Each member is read once.
function hasOtherCredentialType(options: Record<string, any>): boolean {
    for (const key of OTHER_CREDENTIAL_TYPES) {
        if (options[key] !== undefined) return true;
    }
    return false;
}

// Returns credProps (exactly true) and whether a functional extension was requested. Null when extensions
// is neither absent nor an object.
function readExtensions(I: Intrinsics, ext: unknown): { credProps: boolean; unsupported: boolean } | null {
    if (ext === undefined || ext === null) return { credProps: false, unsupported: false };
    if (typeof ext !== "object") return null;
    const keys = I.keys(ext as object);
    let credProps = false;
    let unsupported = false;
    for (const key of keys) {
        if (key === "credProps") credProps = (ext as any).credProps === true;
        else if (containsString(FUNCTIONAL_EXTENSIONS, key) && Boolean((ext as any)[key])) unsupported = true;
    }
    return { credProps, unsupported };
}

function readRp(I: Intrinsics, pk: Record<string, any>): { rpIdRequested: unknown; rpName: string | null } | null {
    const rp = pk.rp;
    if (!isObject(rp)) return null;
    return { rpIdRequested: orNull(rp.id), rpName: displayText(I, rp.name) };
}

function readUser(I: Intrinsics, pk: Record<string, any>): { userId: string | null; userName: string | null; userDisplayName: string | null } | null {
    const user = pk.user;
    if (!isObject(user)) return null;
    return {
        userId: encodedBytes(I, user.id, USER_ID_MIN_BYTES, USER_ID_MAX_BYTES),
        userName: displayText(I, user.name),
        userDisplayName: displayText(I, user.displayName)
    };
}

function readSelection(sel: unknown): Draft | null {
    if (sel === undefined || sel === null) return { attachment: null, residentKey: null, requireResidentKey: null, userVerification: null };
    if (!isObject(sel)) return null;
    return {
        attachment: orNull(sel.authenticatorAttachment),
        residentKey: orNull(sel.residentKey),
        requireResidentKey: orNull(sel.requireResidentKey),
        userVerification: orNull(sel.userVerification)
    };
}

// Shared by both operations: the parts of publicKey that are common to create and get.
function readCommon(I: Intrinsics, pk: Record<string, any>): Draft | null {
    const challenge = encodedBytes(I, pk.challenge, 1, CHALLENGE_MAX_BYTES);
    const timeoutMs = orNull(pk.timeout);
    if (challenge === null) return null;
    return { challenge, timeoutMs };
}

// ---- create ---------------------------------------------------------------------------------------

// Create takes one mediation value Kee acts on (F4): "conditional" for an automatic upgrade. Any other value is
// ignored, as before, so a modal create is handled exactly as it was.
function createMediationOf(value: unknown): string | null {
    return value === "conditional" ? "conditional" : null;
}

function createDraft(I: Intrinsics, options: Record<string, any>, pk: Record<string, any>): Draft | null {
    const rp = readRp(I, pk);
    const user = readUser(I, pk);
    const common = readCommon(I, pk);
    const algs = readAlgs(I, pk.pubKeyCredParams);
    const excludeIds = readIds(I, pk.excludeCredentials, LIST_MAX_ENTRIES);
    const selection = readSelection(pk.authenticatorSelection);
    const extensions = readExtensions(I, pk.extensions);
    if (!rp || !user || !common || !algs || !excludeIds || !selection || !extensions) return null;
    return {
        rpIdRequested: rp.rpIdRequested,
        rpName: rp.rpName,
        userId: user.userId,
        userName: user.userName,
        userDisplayName: user.userDisplayName,
        challenge: common.challenge,
        algs,
        timeoutMs: common.timeoutMs,
        excludeIds,
        attestation: orNull(pk.attestation),
        attachment: selection.attachment,
        residentKey: selection.residentKey,
        requireResidentKey: selection.requireResidentKey,
        userVerification: selection.userVerification,
        credProps: extensions.credProps,
        unsupportedExtensions: extensions.unsupported,
        hasSignal: false,
        mediation: createMediationOf(options.mediation),
        _options: options
    };
}

function extractCreateUnchecked(I: Intrinsics, options: unknown): Extracted<PlainCreateOptions> | null {
    if (!isObject(options)) return null;
    const pk = options.publicKey;
    if (!isObject(pk) || hasOtherCredentialType(options)) return null;
    const signal = readSignal(I, options);
    if (!signal) return null;
    const draft = createDraft(I, options, pk);
    if (!draft) return null;
    draft.hasSignal = signal.hasSignal;
    delete draft._options;
    const parsed = parseCreateOptions(draft);
    return parsed ? { options: parsed, signal: signal.signal } : null;
}

// Returns the copied create options, or null (fall through). Never throws.
export function extractCreate(I: Intrinsics, options: unknown): Extracted<PlainCreateOptions> | null {
    try {
        return extractCreateUnchecked(I, options);
    } catch {
        return null;
    }
}

// ---- get ------------------------------------------------------------------------------------------

// Silent mediation is left to the browser (PASSKEYS_PLAN section 2). Conditional mediation is parsed (F3): the
// wrapper races it with the Kee field icon's answer.
function mediationOf(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return null;
    return value === "optional" || value === "required" || value === "conditional" ? value : undefined;
}

function extractGetUnchecked(I: Intrinsics, options: unknown): Extracted<PlainGetOptions> | null {
    if (!isObject(options)) return null;
    const pk = options.publicKey;
    if (!isObject(pk) || hasOtherCredentialType(options)) return null;
    const mediation = mediationOf(options.mediation);
    if (mediation === undefined) return null;
    const signal = readSignal(I, options);
    if (!signal) return null;
    const common = readCommon(I, pk);
    const allowIds = readIds(I, pk.allowCredentials, LIST_MAX_ENTRIES);
    const extensions = readExtensions(I, pk.extensions);
    if (!common || !allowIds || !extensions) return null;
    const parsed = parseGetOptions({
        rpIdRequested: orNull(pk.rpId),
        challenge: common.challenge,
        timeoutMs: common.timeoutMs,
        allowIds,
        userVerification: orNull(pk.userVerification),
        mediation,
        unsupportedExtensions: extensions.unsupported,
        hasSignal: signal.hasSignal
    });
    return parsed ? { options: parsed, signal: signal.signal } : null;
}

// Returns the copied get options, or null (fall through). Never throws.
export function extractGet(I: Intrinsics, options: unknown): Extracted<PlainGetOptions> | null {
    try {
        return extractGetUnchecked(I, options);
    } catch {
        return null;
    }
}

// ---- signals (F6) -----------------------------------------------------------------------------------

// Copies the members of a signal argument into plain values. Each member is read once through its own data
// descriptor, so no page getter runs. Any missing or wrongly typed member throws, and the caller turns that into
// "post nothing". The bridge and the background check the lengths and encodings again.
function memberOf(I: Intrinsics, target: object, key: string): unknown {
    const desc = I.getOwnPropertyDescriptor(target, key);
    if (!desc || !("value" in desc)) throw new Error("signal member");
    return desc.value;
}

function textMember(I: Intrinsics, target: object, key: string): string {
    const value = memberOf(I, target, key);
    if (typeof value !== "string") throw new Error("signal text");
    return value;
}

// The accepted credential ids: a plain list of strings within the cap (the bridge checks each id).
function idsMember(I: Intrinsics, target: object, key: string): string[] {
    const entries = readList(I, memberOf(I, target, key), SIGNAL_IDS_MAX);
    if (!entries || !entries.every(v => typeof v === "string")) throw new Error("signal ids");
    return entries as string[];
}

// Returns the signal's members as a fresh plain object, or null. Never throws. Presence of the members for each
// kind is checked by the bridge's schema, so an extra or missing member only makes the message be dropped.
export function extractSignal(I: Intrinsics, kind: SignalMessage["s"], options: unknown): Record<string, unknown> | null {
    try {
        if (!isObject(options)) return null;
        const out: Record<string, unknown> = { s: kind, rpId: textMember(I, options, "rpId") };
        if (kind === "unknownCredential") {
            out.credentialId = textMember(I, options, "credentialId");
        } else if (kind === "allAcceptedCredentials") {
            out.userId = textMember(I, options, "userId");
            out.acceptedCredentialIds = idsMember(I, options, "allAcceptedCredentialIds");
        } else {
            out.userId = textMember(I, options, "userId");
            out.name = textMember(I, options, "name");
            // displayName is optional: absent or undefined is left out, and an accessor is refused.
            const desc = I.getOwnPropertyDescriptor(options, "displayName");
            if (desc && (!("value" in desc) || desc.value !== undefined)) out.displayName = textMember(I, options, "displayName");
        }
        return out;
    } catch {
        return null;
    }
}
