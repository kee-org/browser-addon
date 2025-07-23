import { describe, expect, it } from "vitest";
import { cborDecode, cborEncode } from "../../passkeys/cbor";

const hex = (s: string) => Uint8Array.from(s.match(/../g).map(b => parseInt(b, 16)));
const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const ascii = (s: string) => toHex(new TextEncoder().encode(s));

describe("cborEncode against RFC 8949 Appendix A", () => {
    const cases: [unknown, string][] = [
        [0, "00"], [1, "01"], [10, "0a"], [23, "17"], [24, "1818"], [25, "1819"], [100, "1864"],
        [1000, "1903e8"], [1000000, "1a000f4240"], [-1, "20"], [-10, "29"], [-100, "3863"], [-1000, "3903e7"],
        [new Uint8Array(0), "40"], [hex("01020304"), "4401020304"], ["", "60"], ["a", "6161"],
        ["IETF", "6449455446"], [[], "80"], [[1, 2, 3], "83010203"], [[1, [2, 3], [4, 5]], "8301820203820405"],
        [new Map(), "a0"], [new Map<string | number, unknown>([["a", 1], ["b", [2, 3]]]), "a26161016162820203"]
    ];
    for (const [value, expected] of cases) {
        it(`encodes ${expected}`, () => {
            expect(toHex(cborEncode(value as never))).toBe(expected);
        });
    }

    it("sorts map keys by encoded length, then bytewise (CTAP2 canonical order)", () => {
        const map = new Map<string, unknown>([["authData", 1], ["fmt", 2], ["attStmt", 3]]);
        const expected = "a3" + "63" + ascii("fmt") + "02" + "67" + ascii("attStmt") + "03" + "68" + ascii("authData") + "01";
        expect(toHex(cborEncode(map as never))).toBe(expected);
    });

    it("refuses unsupported values with a TypeError (programmer error, not untrusted input)", () => {
        expect(() => cborEncode(1.5 as never)).toThrow(TypeError);
        expect(() => cborEncode(true as never)).toThrow(TypeError);
        expect(() => cborEncode(null as never)).toThrow(TypeError);
    });
});

describe("cborDecode", () => {
    it("decodes the Appendix A cases used by the encoder tests", () => {
        expect(cborDecode(hex("1903e8"))).toBe(1000);
        expect(cborDecode(hex("3903e7"))).toBe(-1000);
        expect(cborDecode(hex("4401020304"))).toEqual(hex("01020304"));
        expect(cborDecode(hex("6449455446"))).toBe("IETF");
        expect(cborDecode(hex("8301820203820405"))).toEqual([1, [2, 3], [4, 5]]);
    });

    it("returns a Map keyed by integers and text, including negative integer keys", () => {
        // a5 | 01 02 | 03 26 | 20 01 | 21 42 01 02 | 22 42 03 04 (lengths in shortest form, F-CBOR)
        const decoded = cborDecode(hex("a50102032620012142010222420304")) as Map<number, unknown>;
        expect(decoded).toBeInstanceOf(Map);
        expect(decoded.size).toBe(5);
        expect(decoded.get(1)).toBe(2);
        expect(decoded.get(3)).toBe(-7);
        expect(decoded.get(-1)).toBe(1);
        expect(decoded.get(-2)).toEqual(hex("0102"));
        expect(decoded.get(-3)).toEqual(hex("0304"));
    });

    it("keeps keys such as __proto__ and constructor as ordinary Map keys", () => {
        const text = "a2" + "69" + ascii("__proto__") + "01" + "6b" + ascii("constructor") + "02";
        const decoded = cborDecode(hex(text)) as Map<string, number>;
        expect(decoded.get("__proto__")).toBe(1);
        expect(decoded.get("constructor")).toBe(2);
        expect(Object.getPrototypeOf(decoded)).toBe(Map.prototype);
    });

    it("F-CBOR: rejects non-shortest-form integer heads (CTAP2 canonical form)", () => {
        expect(cborDecode(hex("1800"))).toBeNull();
        expect(cborDecode(hex("1817"))).toBeNull();
        expect(cborDecode(hex("190099"))).toBeNull();
        expect(cborDecode(hex("1a0000ffff"))).toBeNull();
        expect(cborDecode(hex("1b00000000ffffffff"))).toBeNull();
        expect(cborDecode(hex("3800"))).toBeNull();
        expect(cborDecode(hex("3817"))).toBeNull();
        expect(cborDecode(hex("3a0000ffff"))).toBeNull();
    });

    it("F-CBOR: rejects non-shortest-form lengths of byte strings, text strings, arrays and maps", () => {
        expect(cborDecode(hex("580141"))).toBeNull();
        expect(cborDecode(hex("590001" + "41"))).toBeNull();
        expect(cborDecode(hex("780161"))).toBeNull();
        expect(cborDecode(hex("9801" + "01"))).toBeNull();
        expect(cborDecode(hex("b8010101"))).toBeNull();
    });

    it("F-CBOR: accepts the shortest form at each boundary", () => {
        expect(cborDecode(hex("1818"))).toBe(24);
        expect(cborDecode(hex("190100"))).toBe(256);
        expect(cborDecode(hex("1a00010000"))).toBe(65536);
        expect(cborDecode(hex("1b0000000100000000"))).toBe(4294967296);
        expect(cborDecode(hex("4141"))).toEqual(hex("41"));
    });

    it("rejects indefinite-length byte strings, arrays and maps", () => {
        expect(cborDecode(hex("5f4101ff"))).toBeNull();
        expect(cborDecode(hex("9f01ff"))).toBeNull();
        expect(cborDecode(hex("bf0102ff"))).toBeNull();
    });

    it("rejects duplicate map keys, integer and text", () => {
        expect(cborDecode(hex("a201010102"))).toBeNull();
        expect(cborDecode(hex("a2616101616102"))).toBeNull();
    });

    it("rejects trailing bytes after a complete item", () => {
        expect(cborDecode(hex("0000"))).toBeNull();
        expect(cborDecode(hex("a0ff"))).toBeNull();
    });

    it("rejects tags, floats, simple values, booleans and null", () => {
        for (const h of ["c074323031", "f93c00", "f4", "f5", "f6", "f7", "f90000"]) {
            expect(cborDecode(hex(h))).toBeNull();
        }
    });

    it("rejects reserved additional-information values 28-30", () => {
        expect(cborDecode(hex("1c"))).toBeNull();
        expect(cborDecode(hex("1d"))).toBeNull();
        expect(cborDecode(hex("1e"))).toBeNull();
    });

    it("accepts nesting up to depth 4 and rejects depth 5 (arrays and maps)", () => {
        expect(cborDecode(hex("8181818100"))).toEqual([[[[0]]]]);
        expect(cborDecode(hex("818181818100"))).toBeNull();
        expect(cborDecode(hex("a101a101a101a10100"))).toBeInstanceOf(Map);
        expect(cborDecode(hex("a101a101a101a101a10100"))).toBeNull();
    });

    it("rejects truncated items and lengths that exceed the input", () => {
        expect(cborDecode(hex("5801"))).toBeNull();
        expect(cborDecode(hex("9a00000001"))).toBeNull();
        expect(cborDecode(hex("18"))).toBeNull();
        expect(cborDecode(hex("a2"))).toBeNull();
        expect(cborDecode(new Uint8Array(0))).toBeNull();
    });

    it("rejects text strings that are not valid UTF-8, including a surrogate encoded as UTF-8", () => {
        expect(cborDecode(hex("63eda080"))).toBeNull();
        expect(cborDecode(hex("61ff"))).toBeNull();
    });

    it("rejects map keys that are byte strings, arrays or maps", () => {
        expect(cborDecode(hex("a1410101"))).toBeNull();
        expect(cborDecode(hex("a1800000"))).toBeNull();
        expect(cborDecode(hex("a1a000"))).toBeNull();
    });

    it("rejects integers beyond the safe integer range", () => {
        expect(cborDecode(hex("1b0020000000000000"))).toBeNull();
        expect(cborDecode(hex("3b0020000000000000"))).toBeNull();
        expect(cborDecode(hex("1bffffffffffffffff"))).toBeNull();
    });

    it("rejects non-Uint8Array inputs and oversized inputs without throwing", () => {
        const values: unknown[] = [null, undefined, "a0", [0xa0], new ArrayBuffer(1), { length: 1 }];
        for (const v of values) expect(cborDecode(v)).toBeNull();
        expect(cborDecode(new Uint8Array(20 * 1024).fill(0x41))).toBeNull();
    });

    it("never throws for a sweep of one- and two-byte inputs", () => {
        for (let a = 0; a < 256; a++) {
            expect(() => cborDecode(Uint8Array.of(a))).not.toThrow();
            for (let b = 0; b < 256; b += 17) expect(() => cborDecode(Uint8Array.of(a, b))).not.toThrow();
        }
    });

    it("round-trips the encoder output for a mixed structure", () => {
        const value = new Map<string | number, unknown>([
            [1, 2],
            [-2, new Uint8Array([9, 8, 7])],
            ["fmt", "none"],
            ["list", [1, -1, "x", new Uint8Array(0)]]
        ]);
        const decoded = cborDecode(cborEncode(value as never)) as Map<unknown, unknown>;
        expect(decoded.get(1)).toBe(2);
        expect(decoded.get(-2)).toEqual(new Uint8Array([9, 8, 7]));
        expect(decoded.get("fmt")).toBe("none");
        expect(decoded.get("list")).toEqual([1, -1, "x", new Uint8Array(0)]);
    });
});

describe("exact bytes of the 14.4 structures", () => {
    it("COSE_Key is A5 01 02 03 26 20 01 21 58 20 <x> 22 58 20 <y>", () => {
        const x = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
        const y = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
        const map = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]);
        const expected = "a5" + "0102" + "0326" + "2001" + "2158" + "20" + toHex(x) + "2258" + "20" + toHex(y);
        expect(toHex(cborEncode(map as never))).toBe(expected);
    });

    it("attestation object is A3 63 'fmt' 64 'none' 67 'attStmt' A0 68 'authData' 58 <len> <authData>", () => {
        // 40 bytes, so the byte string header is the one-byte-length form 58 28.
        const authData = Uint8Array.from({ length: 40 }, (_, i) => 0xa0 + (i % 16));
        const map = new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]);
        const expected =
            "a3" + "63" + ascii("fmt") + "64" + ascii("none") + "67" + ascii("attStmt") + "a0" +
            "68" + ascii("authData") + "58" + "28" + toHex(authData);
        expect(toHex(cborEncode(map as never))).toBe(expected);
    });
});
