// The CBOR subset used by WebAuthn and COSE: unsigned and negative integers, byte strings, text
// strings, definite-length arrays and maps. Pure: no imports besides constants, no browser APIs.
//
// The decoder is strict and total. Anything outside the subset (tags, floats, simple values,
// indefinite lengths, duplicate map keys, non-text/non-integer map keys, trailing bytes, nesting
// beyond CBOR_MAX_DEPTH, invalid UTF-8, lengths beyond the input, integer or length heads that are
// not in shortest form) makes it return null.

import { CBOR_MAX_DEPTH, CBOR_MAX_INPUT_BYTES } from "./constants";

export type CborKey = number | string;
export type CborValue = number | string | Uint8Array | CborValue[] | Map<CborKey, CborValue>;

const MAJOR_UNSIGNED = 0;
const MAJOR_NEGATIVE = 1;
const MAJOR_BYTES = 2;
const MAJOR_TEXT = 3;
const MAJOR_ARRAY = 4;
const MAJOR_MAP = 5;

const textEncoder = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export function concatBytes(parts: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const part of parts) total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

// ---- encoding ---------------------------------------------------------------------------------

// Initial byte(s) for a major type and its argument, using the shortest form (RFC 8949 section 3).
function head(major: number, n: number): Uint8Array {
    const m = major << 5;
    if (n < 24) return Uint8Array.of(m | n);
    if (n < 0x100) return Uint8Array.of(m | 24, n);
    if (n < 0x10000) return Uint8Array.of(m | 25, n >>> 8, n & 0xff);
    if (n < 0x100000000) return Uint8Array.of(m | 26, n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    const out = new Uint8Array(9);
    out[0] = m | 27;
    let rest = n;
    for (let i = 8; i >= 1; i--) {
        out[i] = rest % 256;
        rest = Math.floor(rest / 256);
    }
    return out;
}

function encodeInteger(n: number): Uint8Array {
    if (!Number.isSafeInteger(n)) throw new TypeError("CBOR integer out of range");
    return n >= 0 ? head(MAJOR_UNSIGNED, n) : head(MAJOR_NEGATIVE, -1 - n);
}

// Canonical order (CTAP2): shorter encoded keys first, then bytewise.
function compareEncodedKeys(a: Uint8Array, b: Uint8Array): number {
    if (a.length !== b.length) return a.length - b.length;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

function encodeMap(map: Map<CborKey, CborValue>): Uint8Array {
    const entries = Array.from(map.entries(), ([k, v]) => ({ key: encodeItem(k), value: encodeItem(v) }));
    entries.sort((a, b) => compareEncodedKeys(a.key, b.key));
    const parts: Uint8Array[] = [head(MAJOR_MAP, entries.length)];
    for (const entry of entries) parts.push(entry.key, entry.value);
    return concatBytes(parts);
}

function encodeItem(value: unknown): Uint8Array {
    if (typeof value === "number") return encodeInteger(value);
    if (typeof value === "string") {
        const bytes = textEncoder.encode(value);
        return concatBytes([head(MAJOR_TEXT, bytes.length), bytes]);
    }
    if (value instanceof Uint8Array) return concatBytes([head(MAJOR_BYTES, value.length), value]);
    if (Array.isArray(value)) {
        return concatBytes([head(MAJOR_ARRAY, value.length), ...value.map(encodeItem)]);
    }
    if (value instanceof Map) return encodeMap(value);
    throw new TypeError("unsupported CBOR value");
}

// Encodes the supported subset canonically. Inputs are built by this code base, so an unsupported
// value is a programming error and throws a TypeError. Never call this on untrusted data.
export function cborEncode(value: CborValue): Uint8Array {
    return encodeItem(value);
}

// ---- decoding ---------------------------------------------------------------------------------

interface Reader {
    bytes: Uint8Array;
    pos: number;
}

function takeBytes(r: Reader, n: number): Uint8Array {
    if (n > r.bytes.length - r.pos) throw new RangeError("CBOR length exceeds input");
    const out = r.bytes.slice(r.pos, r.pos + n);
    r.pos += n;
    return out;
}

function takeByte(r: Reader): number {
    return takeBytes(r, 1)[0];
}

// Reads the argument for an initial byte's additional information. Only definite forms are accepted,
// and only the shortest form of each argument (CTAP2 canonical CBOR): a value that would fit in a
// shorter head is refused, so every accepted item has exactly one encoding.
function readArgument(r: Reader, info: number): number {
    if (info < 24) return info;
    if (info === 24) return readUint(r, 1, 24);
    if (info === 25) return readUint(r, 2, 0x100);
    if (info === 26) return readUint(r, 4, 0x10000);
    if (info === 27) return readUint(r, 8, 0x100000000);
    throw new RangeError("unsupported CBOR additional information");
}

// `minimum` is the smallest value that needs this many bytes; anything below it is non-shortest.
function readUint(r: Reader, size: number, minimum: number): number {
    const bytes = takeBytes(r, size);
    let value = 0;
    for (const b of bytes) value = value * 256 + b;
    if (!Number.isSafeInteger(value)) throw new RangeError("CBOR argument out of safe range");
    if (value < minimum) throw new RangeError("CBOR argument is not in shortest form");
    return value;
}

function readKey(r: Reader, depth: number): CborKey {
    const key = readItem(r, depth);
    if (typeof key === "number" || typeof key === "string") return key;
    throw new TypeError("unsupported CBOR map key");
}

function readMap(r: Reader, count: number, depth: number): Map<CborKey, CborValue> {
    const map = new Map<CborKey, CborValue>();
    for (let i = 0; i < count; i++) {
        const key = readKey(r, depth + 1);
        if (map.has(key)) throw new TypeError("duplicate CBOR map key");
        map.set(key, readItem(r, depth + 1));
    }
    return map;
}

function readArray(r: Reader, count: number, depth: number): CborValue[] {
    const items: CborValue[] = [];
    for (let i = 0; i < count; i++) items.push(readItem(r, depth + 1));
    return items;
}

// Every element occupies at least one byte, so a count larger than the remaining input is invalid.
function checkCount(r: Reader, count: number): void {
    if (count > r.bytes.length - r.pos) throw new RangeError("CBOR count exceeds input");
}

function readContainer(r: Reader, major: number, arg: number, depth: number): CborValue {
    if (depth > CBOR_MAX_DEPTH) throw new RangeError("CBOR nesting too deep");
    checkCount(r, major === MAJOR_MAP ? arg * 2 : arg);
    return major === MAJOR_ARRAY ? readArray(r, arg, depth) : readMap(r, arg, depth);
}

function readItem(r: Reader, depth: number): CborValue {
    const initial = takeByte(r);
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (info === 31 || major === 6 || major === 7) throw new TypeError("unsupported CBOR item");
    const arg = readArgument(r, info);
    switch (major) {
        case MAJOR_UNSIGNED:
            return arg;
        case MAJOR_NEGATIVE:
            if (arg >= Number.MAX_SAFE_INTEGER) throw new RangeError("CBOR negative out of range");
            return -1 - arg;
        case MAJOR_BYTES:
            return takeBytes(r, arg);
        case MAJOR_TEXT:
            return strictUtf8.decode(takeBytes(r, arg));
        default:
            return readContainer(r, major, arg, depth);
    }
}

// Decodes exactly one item that spans the whole input. Returns null for anything invalid, including
// trailing bytes, oversized input or non-Uint8Array input. Never throws.
export function cborDecode(input: unknown): CborValue | null {
    try {
        if (!(input instanceof Uint8Array) || input.length === 0 || input.length > CBOR_MAX_INPUT_BYTES) return null;
        const r: Reader = { bytes: input, pos: 0 };
        const value = readItem(r, 1);
        return r.pos === input.length ? value : null;
    } catch {
        return null;
    }
}
