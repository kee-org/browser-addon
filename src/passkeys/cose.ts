// COSE_Key for ES256 (EC2, P-256) and its conversion to SubjectPublicKeyInfo. Pure.

import { ES256_ALG } from "./constants";
import { cborDecode, cborEncode } from "./cbor";

// COSE labels (RFC 8152) used by ES256 keys.
const LABEL_KTY = 1;
const LABEL_ALG = 3;
const LABEL_CRV = -1;
const LABEL_X = -2;
const LABEL_Y = -3;
const KTY_EC2 = 2;
const CRV_P256 = 1;
const COORDINATE_BYTES = 32;

// DER prefix of a SubjectPublicKeyInfo for id-ecPublicKey / prime256v1 with an uncompressed point.
// The 65-byte point (0x04 || x || y) follows it, giving 91 bytes in total.
const SPKI_P256_PREFIX = Uint8Array.from([
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
]);

export interface Es256PublicKey {
    x: Uint8Array;
    y: Uint8Array;
}

// Builds the canonical CTAP2 COSE_Key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}. Returns null unless both
// coordinates are exactly 32 bytes.
export function encodeEs256CoseKey(x: Uint8Array, y: Uint8Array): Uint8Array | null {
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array)) return null;
    if (x.length !== COORDINATE_BYTES || y.length !== COORDINATE_BYTES) return null;
    const map = new Map<number, unknown>([
        [LABEL_KTY, KTY_EC2],
        [LABEL_ALG, ES256_ALG],
        [LABEL_CRV, CRV_P256],
        [LABEL_X, x.slice()],
        [LABEL_Y, y.slice()]
    ]);
    return cborEncode(map as never);
}

// Accepts only a single CBOR map with exactly the five ES256 labels and the right value types.
// Returns copies of the coordinates, or null. Never throws.
export function parseEs256CoseKey(bytes: unknown): Es256PublicKey | null {
    try {
        const map = cborDecode(bytes);
        if (!(map instanceof Map) || map.size !== 5) return null;
        if (map.get(LABEL_KTY) !== KTY_EC2 || map.get(LABEL_ALG) !== ES256_ALG) return null;
        if (map.get(LABEL_CRV) !== CRV_P256) return null;
        const x = map.get(LABEL_X);
        const y = map.get(LABEL_Y);
        if (!isCoordinate(x) || !isCoordinate(y)) return null;
        return { x: x.slice(), y: y.slice() };
    } catch {
        return null;
    }
}

function isCoordinate(value: unknown): value is Uint8Array {
    return value instanceof Uint8Array && value.length === COORDINATE_BYTES;
}

// SubjectPublicKeyInfo DER for the key in a COSE_Key, the value getPublicKey() returns (91 bytes).
export function spkiFromCose(cose: unknown): Uint8Array | null {
    const key = parseEs256CoseKey(cose);
    if (!key) return null;
    const out = new Uint8Array(SPKI_P256_PREFIX.length + 1 + 2 * COORDINATE_BYTES);
    out.set(SPKI_P256_PREFIX, 0);
    out[SPKI_P256_PREFIX.length] = 0x04;
    out.set(key.x, SPKI_P256_PREFIX.length + 1);
    out.set(key.y, SPKI_P256_PREFIX.length + 1 + COORDINATE_BYTES);
    return out;
}
