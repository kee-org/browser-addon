// Strict base64url (RFC 4648 section 5, no padding). Pure: no imports, no browser APIs.
// Decoding is strict on purpose: padding, "+", "/", whitespace and non-canonical trailing bits are
// all rejected, so every accepted string has exactly one spelling.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const LOOKUP: Int16Array = (() => {
    const table = new Int16Array(128).fill(-1);
    for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
    return table;
})();

export function base64urlEncode(bytes: Uint8Array): string {
    let out = "";
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
    }
    const rest = bytes.length - i;
    if (rest === 1) {
        const n = bytes[i] << 16;
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    } else if (rest === 2) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63];
    }
    return out;
}

// Returns the decoded bytes, or null when the input is not a canonical base64url string whose decoded
// length lies in [minBytes, maxBytes]. Never throws; the length is checked before any decoding.
export function base64urlDecode(text: unknown, minBytes: number, maxBytes: number): Uint8Array | null {
    if (typeof text !== "string") return null;
    if (text.length > Math.ceil((maxBytes * 4) / 3) + 3) return null;
    if (text.length % 4 === 1) return null;
    const outLength = Math.floor((text.length * 3) / 4);
    if (outLength < minBytes || outLength > maxBytes) return null;
    const out = new Uint8Array(outLength);
    const leftover = decodeInto(text, out);
    return leftover === null ? null : out;
}

// Fills `out` and returns the number of unused bits at the end, or null for an invalid character or
// non-zero unused bits.
function decodeInto(text: string, out: Uint8Array): number | null {
    let acc = 0;
    let bits = 0;
    let o = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        const value = code < 128 ? LOOKUP[code] : -1;
        if (value < 0) return null;
        acc = ((acc << 6) | value) & 0xfffff;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[o++] = (acc >> bits) & 0xff;
        }
    }
    if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) return null;
    return bits;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}
