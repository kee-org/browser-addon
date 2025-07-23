import { describe, expect, it } from "vitest";
import { cborEncode } from "../../passkeys/cbor";
import { encodeEs256CoseKey, parseEs256CoseKey, spkiFromCose } from "../../passkeys/cose";

const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");

async function freshKey() {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    return { raw, spki, x: raw.slice(1, 33), y: raw.slice(33, 65) };
}

describe("encodeEs256CoseKey / parseEs256CoseKey", () => {
    it("emits the exact 14.4 bytes for fixed coordinates", () => {
        const x = Uint8Array.from({ length: 32 }, (_, i) => i);
        const y = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
        const bytes = encodeEs256CoseKey(x, y);
        expect(bytes).not.toBeNull();
        const expected = "a5" + "0102" + "0326" + "2001" + "2158" + "20" + toHex(x) + "2258" + "20" + toHex(y);
        expect(toHex(bytes)).toBe(expected);
    });

    it("round-trips coordinates", async () => {
        const key = await freshKey();
        const parsed = parseEs256CoseKey(encodeEs256CoseKey(key.x, key.y));
        expect(parsed.x).toEqual(key.x);
        expect(parsed.y).toEqual(key.y);
    });

    it("refuses coordinates that are not 32 bytes", () => {
        const ok = new Uint8Array(32);
        expect(encodeEs256CoseKey(new Uint8Array(31), ok)).toBeNull();
        expect(encodeEs256CoseKey(ok, new Uint8Array(33))).toBeNull();
    });

    const keyWith = (overrides: Map<number, unknown>) => {
        const base = new Map<number, unknown>([
            [1, 2], [3, -7], [-1, 1],
            [-2, new Uint8Array(32).fill(1)], [-3, new Uint8Array(32).fill(2)]
        ]);
        for (const [k, v] of overrides) {
            if (v === undefined) base.delete(k);
            else base.set(k, v);
        }
        return cborEncode(base as never);
    };

    it("accepts a well-formed ES256 key", () => {
        expect(parseEs256CoseKey(keyWith(new Map()))).not.toBeNull();
    });

    it("rejects the wrong kty (must be 2, EC2)", () => {
        expect(parseEs256CoseKey(keyWith(new Map([[1, 3]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[1, "EC2"]])))).toBeNull();
    });

    it("rejects the wrong alg (must be -7, ES256)", () => {
        expect(parseEs256CoseKey(keyWith(new Map([[3, -257]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[3, -8]])))).toBeNull();
    });

    it("rejects the wrong curve (must be 1, P-256)", () => {
        expect(parseEs256CoseKey(keyWith(new Map([[-1, 2]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[-1, 8]])))).toBeNull();
    });

    it("rejects coordinates of the wrong length", () => {
        expect(parseEs256CoseKey(keyWith(new Map([[-2, new Uint8Array(31)]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[-3, new Uint8Array(33)]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[-3, "AAAA"]])))).toBeNull();
    });

    it("rejects missing labels and extra labels", () => {
        expect(parseEs256CoseKey(keyWith(new Map([[-3, undefined]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[-3, undefined], [4, 1]])))).toBeNull();
        expect(parseEs256CoseKey(keyWith(new Map([[-4, 1]])))).toBeNull();
    });

    it("rejects bytes that are not a single CBOR map", () => {
        expect(parseEs256CoseKey(new Uint8Array([0x01]))).toBeNull();
        expect(parseEs256CoseKey(new Uint8Array(0))).toBeNull();
        expect(parseEs256CoseKey(Uint8Array.from([...keyWith(new Map()), 0x00]))).toBeNull();
    });

    it("is total for hostile input values", () => {
        expect(parseEs256CoseKey(null)).toBeNull();
        expect(parseEs256CoseKey("A5")).toBeNull();
        expect(parseEs256CoseKey(new ArrayBuffer(4))).toBeNull();
    });
});

describe("spkiFromCose", () => {
    it("equals WebCrypto's SPKI export of the same P-256 public key", async () => {
        for (let i = 0; i < 3; i++) {
            const key = await freshKey();
            const spki = spkiFromCose(encodeEs256CoseKey(key.x, key.y));
            expect(spki).not.toBeNull();
            expect(spki).toEqual(key.spki);
            expect(spki.length).toBe(91);
        }
    });

    it("returns null for anything that is not a valid ES256 key", () => {
        expect(spkiFromCose(keyWithAlg(-257))).toBeNull();
        expect(spkiFromCose(new Uint8Array(0))).toBeNull();
    });
});

function keyWithAlg(alg: number): Uint8Array {
    return cborEncode(new Map<number, unknown>([
        [1, 2], [3, alg], [-1, 1],
        [-2, new Uint8Array(32)], [-3, new Uint8Array(32)]
    ]) as never);
}
