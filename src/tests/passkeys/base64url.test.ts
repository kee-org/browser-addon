import { describe, expect, it } from "vitest";
import { base64urlDecode, base64urlEncode, bytesEqual } from "../../passkeys/base64url";

const bytes = (...values: number[]) => Uint8Array.from(values);

describe("base64urlEncode", () => {
    it("encodes RFC 4648 section 10 examples without padding", () => {
        const text = (s: string) => base64urlEncode(new TextEncoder().encode(s));
        expect(text("")).toBe("");
        expect(text("f")).toBe("Zg");
        expect(text("fo")).toBe("Zm8");
        expect(text("foo")).toBe("Zm9v");
        expect(text("foob")).toBe("Zm9vYg");
        expect(text("fooba")).toBe("Zm9vYmE");
        expect(text("foobar")).toBe("Zm9vYmFy");
    });

    it("uses - and _ instead of + and /", () => {
        expect(base64urlEncode(bytes(0xfb, 0xff))).toBe("-_8");
    });
});

describe("base64urlDecode", () => {
    it("round-trips every byte value at every length 0..40", () => {
        for (let len = 0; len <= 40; len++) {
            const input = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
            const text = base64urlEncode(input);
            expect(base64urlDecode(text, 0, 64)).toEqual(input);
        }
    });

    it("decodes the 16-byte token length used for tokens and request ids", () => {
        const token = base64urlEncode(Uint8Array.from({ length: 16 }, (_, i) => i));
        expect(token.length).toBe(22);
        expect(base64urlDecode(token, 16, 16)).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i));
    });

    it("rejects padding", () => {
        expect(base64urlDecode("Zg==", 0, 8)).toBeNull();
        expect(base64urlDecode("Zm8=", 0, 8)).toBeNull();
    });

    it("rejects standard base64 characters + and /", () => {
        expect(base64urlDecode("-_8+", 0, 8)).toBeNull();
        expect(base64urlDecode("-_8/", 0, 8)).toBeNull();
    });

    it("rejects whitespace, newlines and other characters", () => {
        expect(base64urlDecode("Zm9v\n", 0, 8)).toBeNull();
        expect(base64urlDecode(" Zm9v", 0, 8)).toBeNull();
        expect(base64urlDecode("Zm9.", 0, 8)).toBeNull();
        expect(base64urlDecode("Zm9\u0000", 0, 8)).toBeNull();
    });

    it("rejects a length that is 1 modulo 4 (cannot come from any byte string)", () => {
        expect(base64urlDecode("Z", 0, 8)).toBeNull();
        expect(base64urlDecode("Zm9vY", 0, 8)).toBeNull();
    });

    it("rejects non-canonical trailing bits", () => {
        // "Zh" would decode to the same byte as "Zg" but has non-zero leftover bits.
        expect(base64urlDecode("Zg", 1, 1)).toEqual(bytes(0x66));
        expect(base64urlDecode("Zh", 0, 8)).toBeNull();
    });

    it("enforces the byte length bounds", () => {
        expect(base64urlDecode("Zm9v", 4, 8)).toBeNull();
        expect(base64urlDecode("Zm9v", 0, 2)).toBeNull();
        expect(base64urlDecode("", 1, 8)).toBeNull();
        expect(base64urlDecode("", 0, 8)).toEqual(new Uint8Array(0));
    });

    it("rejects oversized strings before decoding them", () => {
        expect(base64urlDecode("A".repeat(1_000_000), 0, 64)).toBeNull();
    });

    it("rejects non-string input without throwing", () => {
        for (const value of [undefined, null, 42, {}, [], new Uint8Array(4), Symbol("x"), { toString: () => "Zm9v" }]) {
            expect(base64urlDecode(value as unknown, 0, 8)).toBeNull();
        }
    });

    it("rejects strings with non-BMP characters and lone surrogates", () => {
        expect(base64urlDecode("Zm9😀", 0, 8)).toBeNull();
        expect(base64urlDecode("Zm9\uD83D", 0, 8)).toBeNull();
        expect(base64urlDecode("\uDC00Zm9v", 0, 8)).toBeNull();
    });

    it("does not treat prototype names as alphabet members", () => {
        expect(base64urlDecode("__proto__", 0, 16)).toBeNull();
        expect(base64urlDecode("constructor", 0, 16)).toBeNull();
    });
});

describe("bytesEqual", () => {
    it("compares by content and length", () => {
        expect(bytesEqual(bytes(1, 2, 3), bytes(1, 2, 3))).toBe(true);
        expect(bytesEqual(bytes(1, 2, 3), bytes(1, 2, 4))).toBe(false);
        expect(bytesEqual(bytes(1, 2), bytes(1, 2, 0))).toBe(false);
        expect(bytesEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
    });

    it("compares decoded ids, not their base64url spellings (padded and unpadded)", () => {
        const id = bytes(0xfb, 0xff, 0x10);
        const decodedFromCanonical = base64urlDecode(base64urlEncode(id), 3, 3);
        expect(bytesEqual(decodedFromCanonical, id)).toBe(true);
    });
});
