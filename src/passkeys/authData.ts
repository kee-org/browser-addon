// authenticatorData (WebAuthn section 6.1), the attestation object with fmt "none", and the DER
// ECDSA signature shape check. Pure: no browser APIs.

import { AAGUID_LENGTH, CREDENTIAL_ID_MAX_BYTES, CREDENTIAL_ID_MIN_BYTES } from "./constants";
import { cborDecode, cborEncode, concatBytes } from "./cbor";

export const FLAG_UP = 0x01;
export const FLAG_RFU1 = 0x02;
export const FLAG_UV = 0x04;
export const FLAG_BE = 0x08;
export const FLAG_BS = 0x10;
export const FLAG_RFU2 = 0x20;
export const FLAG_AT = 0x40;
export const FLAG_ED = 0x80;

const RP_ID_HASH_BYTES = 32;
const ASSERTION_LENGTH = RP_ID_HASH_BYTES + 1 + 4;
const ATTESTED_HEADER_END = ASSERTION_LENGTH + AAGUID_LENGTH + 2;

export interface AuthenticatorFlags {
    up: boolean;
    uv: boolean;
    be: boolean;
    bs: boolean;
    at: boolean;
    ed: boolean;
    rfu1: boolean;
    rfu2: boolean;
}

export interface AttestedCredentialData {
    aaguid: Uint8Array;
    credentialId: Uint8Array;
    coseKey: Uint8Array;
}

export interface ParsedAuthenticatorData {
    rpIdHash: Uint8Array;
    flagsByte: number;
    flags: AuthenticatorFlags;
    signCount: number;
    attested: AttestedCredentialData | null;
}

export interface AuthenticatorDataInput {
    rpIdHash: Uint8Array;
    flagsByte: number;
    signCount: number;
    attested: AttestedCredentialData | null;
}

function flagsFromByte(flags: number): AuthenticatorFlags {
    return {
        up: (flags & FLAG_UP) !== 0,
        uv: (flags & FLAG_UV) !== 0,
        be: (flags & FLAG_BE) !== 0,
        bs: (flags & FLAG_BS) !== 0,
        at: (flags & FLAG_AT) !== 0,
        ed: (flags & FLAG_ED) !== 0,
        rfu1: (flags & FLAG_RFU1) !== 0,
        rfu2: (flags & FLAG_RFU2) !== 0
    };
}

function isAttestedShapeValid(attested: AttestedCredentialData): boolean {
    const { aaguid, credentialId, coseKey } = attested;
    if (!(aaguid instanceof Uint8Array) || aaguid.length !== AAGUID_LENGTH) return false;
    if (!(credentialId instanceof Uint8Array)) return false;
    if (credentialId.length < CREDENTIAL_ID_MIN_BYTES || credentialId.length > CREDENTIAL_ID_MAX_BYTES) return false;
    return coseKey instanceof Uint8Array && cborDecode(coseKey) !== null;
}

function isBuildInputValid(input: AuthenticatorDataInput): boolean {
    const { rpIdHash, flagsByte, signCount, attested } = input;
    if (!(rpIdHash instanceof Uint8Array) || rpIdHash.length !== RP_ID_HASH_BYTES) return false;
    if (!Number.isInteger(flagsByte) || flagsByte < 0 || flagsByte > 0xff) return false;
    if (flagsByte & FLAG_ED) return false;
    if (!Number.isInteger(signCount) || signCount < 0 || signCount > 0xffffffff) return false;
    const hasAt = (flagsByte & FLAG_AT) !== 0;
    if (hasAt !== (attested !== null)) return false;
    return attested === null || isAttestedShapeValid(attested);
}

function counterBytes(signCount: number): Uint8Array {
    return Uint8Array.of(signCount >>> 24, (signCount >>> 16) & 0xff, (signCount >>> 8) & 0xff, signCount & 0xff);
}

function attestedBytes(attested: AttestedCredentialData): Uint8Array {
    const length = Uint8Array.of(attested.credentialId.length >>> 8, attested.credentialId.length & 0xff);
    return concatBytes([attested.aaguid, length, attested.credentialId, attested.coseKey]);
}

// Builds authenticatorData. Returns null for any input that breaks the 14.4 layout rules (wrong
// lengths, ED set, AT not matching the presence of attested data, malformed COSE key).
export function buildAuthenticatorData(input: AuthenticatorDataInput): Uint8Array | null {
    if (!isBuildInputValid(input)) return null;
    const parts = [input.rpIdHash, Uint8Array.of(input.flagsByte), counterBytes(input.signCount)];
    if (input.attested) parts.push(attestedBytes(input.attested));
    return concatBytes(parts);
}

function parseAttested(bytes: Uint8Array): AttestedCredentialData | null {
    if (bytes.length < ATTESTED_HEADER_END) return null;
    const credentialLength = (bytes[ASSERTION_LENGTH + AAGUID_LENGTH] << 8) | bytes[ATTESTED_HEADER_END - 1];
    if (credentialLength < CREDENTIAL_ID_MIN_BYTES || credentialLength > CREDENTIAL_ID_MAX_BYTES) return null;
    const credentialEnd = ATTESTED_HEADER_END + credentialLength;
    if (credentialEnd >= bytes.length) return null;
    const coseKey = bytes.slice(credentialEnd);
    if (cborDecode(coseKey) === null) return null;
    return {
        aaguid: bytes.slice(ASSERTION_LENGTH, ASSERTION_LENGTH + AAGUID_LENGTH),
        credentialId: bytes.slice(ATTESTED_HEADER_END, credentialEnd),
        coseKey
    };
}

// Parses authenticatorData for either the assertion layout (37 bytes) or the creation layout (with
// attested credential data). Structural only: it returns the flags as they are, and the callers apply
// the flag rules of SI-19c. Returns null for ED, truncation, trailing bytes or a malformed COSE key.
export function parseAuthenticatorData(bytes: unknown): ParsedAuthenticatorData | null {
    if (!(bytes instanceof Uint8Array) || bytes.length < ASSERTION_LENGTH) return null;
    const flagsByte = bytes[RP_ID_HASH_BYTES];
    if (flagsByte & FLAG_ED) return null;
    const hasAttested = (flagsByte & FLAG_AT) !== 0;
    if (!hasAttested && bytes.length !== ASSERTION_LENGTH) return null;
    const attested = hasAttested ? parseAttested(bytes) : null;
    if (hasAttested && attested === null) return null;
    const counter = bytes.subarray(RP_ID_HASH_BYTES + 1, ASSERTION_LENGTH);
    return {
        rpIdHash: bytes.slice(0, RP_ID_HASH_BYTES),
        flagsByte,
        flags: flagsFromByte(flagsByte),
        signCount: ((counter[0] << 24) >>> 0) + ((counter[1] << 16) | (counter[2] << 8) | counter[3]),
        attested
    };
}

export interface AttestationObject {
    fmt: "none";
    authData: Uint8Array;
}

// Attestation object with fmt "none" and an empty attStmt (14.4).
export function buildAttestationObject(authData: Uint8Array): Uint8Array {
    return cborEncode(new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map<string, unknown>()],
        ["authData", authData]
    ]) as never);
}

// Accepts only fmt "none", an empty attStmt and a byte string authData, with exactly those three keys.
export function parseAttestationObject(bytes: unknown): AttestationObject | null {
    const map = cborDecode(bytes);
    if (!(map instanceof Map) || map.size !== 3) return null;
    const fmt = map.get("fmt");
    const attStmt = map.get("attStmt");
    const authData = map.get("authData");
    if (fmt !== "none" || !(attStmt instanceof Map) || attStmt.size !== 0) return null;
    if (!(authData instanceof Uint8Array)) return null;
    return { fmt: "none", authData: authData.slice() };
}

// Strict DER for an ECDSA signature: SEQUENCE of two positive minimal INTEGERs of at most 33 bytes,
// with short-form lengths only and no trailing bytes (WebAuthn section 6.1.1 requires DER for ES256).
function readDerInteger(bytes: Uint8Array, pos: number): number {
    if (pos + 2 > bytes.length || bytes[pos] !== 0x02) return -1;
    const length = bytes[pos + 1];
    const start = pos + 2;
    const end = start + length;
    if (length < 1 || length > 33 || end > bytes.length) return -1;
    if (bytes[start] & 0x80) return -1;
    if (length > 1 && bytes[start] === 0x00 && (bytes[start + 1] & 0x80) === 0) return -1;
    let nonZero = false;
    for (let i = start; i < end; i++) {
        if (bytes[i] !== 0) nonZero = true;
    }
    return nonZero ? end : -1;
}

export function isDerEcdsaSignature(bytes: unknown): boolean {
    if (!(bytes instanceof Uint8Array) || bytes.length < 8 || bytes.length > 72) return false;
    if (bytes[0] !== 0x30 || bytes[1] !== bytes.length - 2) return false;
    const afterR = readDerInteger(bytes, 2);
    if (afterR < 0) return false;
    return readDerInteger(bytes, afterR) === bytes.length;
}

// Reads one DER INTEGER for derEcdsaToRaw. The value is left-padded to 32 bytes. At most one leading
// 0x00 is allowed, and only when it exists to clear the high bit of the next byte. Returns null for
// zero, for more than 32 significant bytes, and for any other encoding.
function readRawInteger(bytes: Uint8Array, pos: number): { value: Uint8Array; end: number } | null {
    if (pos + 2 > bytes.length || bytes[pos] !== 0x02) return null;
    const length = bytes[pos + 1];
    const start = pos + 2;
    const end = start + length;
    if (length < 1 || length > 33 || end > bytes.length) return null;
    let body = bytes.subarray(start, end);
    if (body[0] & 0x80) return null;
    if (body[0] === 0x00) {
        if (body.length < 2 || (body[1] & 0x80) === 0) return null;
        body = body.subarray(1);
    }
    if (body.length > 32 || body.every(b => b === 0)) return null;
    const value = new Uint8Array(32);
    value.set(body, 32 - body.length);
    return { value, end };
}

// Converts a DER ECDSA signature (the shape isDerEcdsaSignature accepts) to IEEE P1363 r || s, which
// is what WebCrypto's verify expects. Returns null for anything that is not exactly that shape.
export function derEcdsaToRaw(der: Uint8Array): Uint8Array | null {
    if (!(der instanceof Uint8Array) || der.length < 8 || der.length > 72) return null;
    if (der[0] !== 0x30 || der[1] !== der.length - 2) return null;
    const r = readRawInteger(der, 2);
    if (!r) return null;
    const s = readRawInteger(der, r.end);
    if (!s || s.end !== der.length) return null;
    const raw = new Uint8Array(64);
    raw.set(r.value, 0);
    raw.set(s.value, 32);
    return raw;
}
