import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bytesEqual } from "../../passkeys/base64url";
import {
    buildAttestationObject,
    buildAuthenticatorData,
    FLAG_AT,
    FLAG_BE,
    FLAG_BS,
    FLAG_ED,
    FLAG_RFU1,
    FLAG_RFU2,
    FLAG_UP,
    FLAG_UV,
    isDerEcdsaSignature,
    parseAttestationObject,
    parseAuthenticatorData
} from "../../passkeys/authData";
import { cborEncode } from "../../passkeys/cbor";
import { encodeEs256CoseKey } from "../../passkeys/cose";

const rpIdHash = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const cose = encodeEs256CoseKey(new Uint8Array(32).fill(7), new Uint8Array(32).fill(9));
const credentialId = Uint8Array.from({ length: 32 }, (_, i) => 0xc0 + (i % 32));
const aaguid = new Uint8Array(16);

const assertion = (flagsByte: number, signCount = 0) =>
    buildAuthenticatorData({ rpIdHash, flagsByte, signCount, attested: null });
const creation = (flagsByte = FLAG_UP | FLAG_AT | FLAG_BE | FLAG_BS) =>
    buildAuthenticatorData({ rpIdHash, flagsByte, signCount: 0, attested: { aaguid, credentialId, coseKey: cose } });

describe("buildAuthenticatorData", () => {
    it("builds the 37-byte assertion layout", () => {
        const bytes = assertion(FLAG_UP | FLAG_BE | FLAG_BS, 0);
        expect(bytes.length).toBe(37);
        expect(bytesEqual(bytes.slice(0, 32), rpIdHash)).toBe(true);
        expect(bytes[32]).toBe(0x19);
        expect(Array.from(bytes.slice(33))).toEqual([0, 0, 0, 0]);
    });

    it("builds the creation layout with AAGUID, length, credential id and COSE key", () => {
        const bytes = creation();
        expect(bytes[32]).toBe(FLAG_UP | FLAG_AT | FLAG_BE | FLAG_BS);
        expect(bytes.slice(37, 53)).toEqual(new Uint8Array(16));
        expect(bytes[53]).toBe(0);
        expect(bytes[54]).toBe(32);
        expect(bytesEqual(bytes.slice(55, 87), credentialId)).toBe(true);
        expect(bytesEqual(bytes.slice(87), cose)).toBe(true);
    });

    it("refuses a bad RP ID hash length", () => {
        expect(buildAuthenticatorData({ rpIdHash: new Uint8Array(31), flagsByte: FLAG_UP, signCount: 0, attested: null })).toBeNull();
    });

    it("refuses a signature counter outside 0..2^32-1", () => {
        expect(buildAuthenticatorData({ rpIdHash, flagsByte: FLAG_UP, signCount: -1, attested: null })).toBeNull();
        expect(buildAuthenticatorData({ rpIdHash, flagsByte: FLAG_UP, signCount: 2 ** 32, attested: null })).toBeNull();
    });

    it("refuses ED, and an AT flag that does not match the presence of attested data", () => {
        expect(buildAuthenticatorData({ rpIdHash, flagsByte: FLAG_UP | FLAG_ED, signCount: 0, attested: null })).toBeNull();
        expect(buildAuthenticatorData({ rpIdHash, flagsByte: FLAG_UP, signCount: 0, attested: { aaguid, credentialId, coseKey: cose } })).toBeNull();
        expect(buildAuthenticatorData({ rpIdHash, flagsByte: FLAG_UP | FLAG_AT, signCount: 0, attested: null })).toBeNull();
    });

    it("refuses malformed attested data", () => {
        const base = { rpIdHash, flagsByte: FLAG_UP | FLAG_AT, signCount: 0 };
        expect(buildAuthenticatorData({ ...base, attested: { aaguid: new Uint8Array(15), credentialId, coseKey: cose } })).toBeNull();
        expect(buildAuthenticatorData({ ...base, attested: { aaguid, credentialId: new Uint8Array(0), coseKey: cose } })).toBeNull();
        expect(buildAuthenticatorData({ ...base, attested: { aaguid, credentialId: new Uint8Array(1024), coseKey: cose } })).toBeNull();
        expect(buildAuthenticatorData({ ...base, attested: { aaguid, credentialId, coseKey: new Uint8Array([1, 2]) } })).toBeNull();
    });
});

describe("parseAuthenticatorData", () => {
    it("parses an assertion layout", () => {
        const parsed = parseAuthenticatorData(assertion(FLAG_UP | FLAG_BE | FLAG_BS, 0));
        expect(parsed).not.toBeNull();
        expect(bytesEqual(parsed.rpIdHash, rpIdHash)).toBe(true);
        expect(parsed.signCount).toBe(0);
        expect(parsed.attested).toBeNull();
        expect(parsed.flags).toEqual({ up: true, uv: false, be: true, bs: true, at: false, ed: false, rfu1: false, rfu2: false });
    });

    it("parses a creation layout and returns the attested credential data", () => {
        const parsed = parseAuthenticatorData(creation());
        expect(parsed).not.toBeNull();
        expect(parsed.flags.at).toBe(true);
        expect(bytesEqual(parsed.attested.aaguid, aaguid)).toBe(true);
        expect(bytesEqual(parsed.attested.credentialId, credentialId)).toBe(true);
        expect(bytesEqual(parsed.attested.coseKey, cose)).toBe(true);
    });

    it("parses every flag byte value that does not set ED", () => {
        for (let flags = 0; flags < 256; flags++) {
            const bytes = flags & FLAG_AT ? creation(flags) : assertion(flags);
            if (flags & FLAG_ED) {
                expect(parseAuthenticatorData(bytes)).toBeNull();
                continue;
            }
            const parsed = parseAuthenticatorData(bytes);
            expect(parsed).not.toBeNull();
            expect(parsed.flagsByte).toBe(flags);
            expect(parsed.flags.up).toBe((flags & FLAG_UP) !== 0);
            expect(parsed.flags.uv).toBe((flags & FLAG_UV) !== 0);
            expect(parsed.flags.be).toBe((flags & FLAG_BE) !== 0);
            expect(parsed.flags.bs).toBe((flags & FLAG_BS) !== 0);
            expect(parsed.flags.rfu1).toBe((flags & FLAG_RFU1) !== 0);
            expect(parsed.flags.rfu2).toBe((flags & FLAG_RFU2) !== 0);
        }
    });

    it("rejects the ED flag in every combination", () => {
        expect(parseAuthenticatorData(assertion(FLAG_UP | FLAG_ED))).toBeNull();
        expect(parseAuthenticatorData(creation(FLAG_UP | FLAG_AT | FLAG_ED))).toBeNull();
    });

    it("rejects an assertion-length buffer whose AT flag is set but carries no attested data", () => {
        expect(parseAuthenticatorData(assertion(FLAG_UP | FLAG_AT))).toBeNull();
    });

    it("rejects a buffer with AT clear that is longer than 37 bytes", () => {
        const bytes = Uint8Array.from([...assertion(FLAG_UP), 0]);
        expect(parseAuthenticatorData(bytes)).toBeNull();
    });

    it("rejects every truncation of a valid creation layout", () => {
        const full = creation();
        for (let len = 0; len < full.length; len++) {
            expect(parseAuthenticatorData(full.slice(0, len))).toBeNull();
        }
    });

    it("rejects trailing bytes after the COSE key", () => {
        const bytes = Uint8Array.from([...creation(), 0x00]);
        expect(parseAuthenticatorData(bytes)).toBeNull();
    });

    it("rejects a credential id length above 1023 bytes", () => {
        const bytes = creation();
        bytes[53] = 0x04;
        bytes[54] = 0x00;
        expect(parseAuthenticatorData(bytes)).toBeNull();
    });

    it("reads the signature counter big-endian", () => {
        const parsed = parseAuthenticatorData(assertion(FLAG_UP, 0x01020304));
        expect(parsed.signCount).toBe(0x01020304);
    });

    it("is total for hostile input types", () => {
        for (const value of [null, undefined, "x", [1, 2], new ArrayBuffer(37), { length: 37 }]) {
            expect(parseAuthenticatorData(value)).toBeNull();
        }
    });

    it("the rpIdHash equals SHA-256 of the RP ID for the parsed layout", () => {
        const rpId = "login.example.com";
        const hash = new Uint8Array(createHash("sha256").update(rpId, "utf8").digest());
        const bytes = buildAuthenticatorData({ rpIdHash: hash, flagsByte: FLAG_UP, signCount: 0, attested: null });
        expect(bytesEqual(parseAuthenticatorData(bytes).rpIdHash, hash)).toBe(true);
        expect(bytesEqual(parseAuthenticatorData(bytes).rpIdHash, rpIdHash)).toBe(false);
    });
});

describe("attestation object", () => {
    it("builds fmt none with an empty attStmt around the authData", () => {
        const authData = creation();
        const object = buildAttestationObject(authData);
        const parsed = parseAttestationObject(object);
        expect(parsed).not.toBeNull();
        expect(parsed.fmt).toBe("none");
        expect(bytesEqual(parsed.authData, authData)).toBe(true);
    });

    it("rejects a non-none format", () => {
        const map = new Map<string, unknown>([["fmt", "packed"], ["attStmt", new Map()], ["authData", creation()]]);
        expect(parseAttestationObject(cborEncode(map as never))).toBeNull();
    });

    it("rejects a non-empty attStmt, extra keys, a missing authData and non-CBOR input", () => {
        // a3 63 fmt 64 none 67 attStmt a1 01 01 68 authData 40
        const nonEmpty = Uint8Array.from([0xa3, 0x63, 0x66, 0x6d, 0x74, 0x64, 0x6e, 0x6f, 0x6e, 0x65, 0x67, 0x61, 0x74, 0x74, 0x53, 0x74, 0x6d, 0x74, 0xa1, 0x01, 0x01, 0x68, 0x61, 0x75, 0x74, 0x68, 0x44, 0x61, 0x74, 0x61, 0x40]);
        expect(parseAttestationObject(nonEmpty)).toBeNull();
        // a2 63 fmt 64 none 67 attStmt a0 (no authData)
        const missing = Uint8Array.from([0xa2, 0x63, 0x66, 0x6d, 0x74, 0x64, 0x6e, 0x6f, 0x6e, 0x65, 0x67, 0x61, 0x74, 0x74, 0x53, 0x74, 0x6d, 0x74, 0xa0]);
        expect(parseAttestationObject(missing)).toBeNull();
        expect(parseAttestationObject(new Uint8Array([1, 2, 3]))).toBeNull();
        expect(parseAttestationObject("a3")).toBeNull();
    });
});

describe("isDerEcdsaSignature", () => {
    const cases: [string, number[], boolean][] = [
        ["minimal r=1 s=1", [0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01], true],
        ["r with high bit needs a 0x00 prefix", [0x30, 0x07, 0x02, 0x02, 0x00, 0x80, 0x02, 0x01, 0x01], true],
        ["high bit without prefix is negative", [0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x01], false],
        ["non-minimal 0x00 prefix", [0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01], false],
        ["zero r", [0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01], false],
        ["zero-length integer", [0x30, 0x05, 0x02, 0x00, 0x02, 0x01, 0x01], false],
        ["trailing byte after s", [0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x00], false],
        ["sequence length too short", [0x30, 0x05, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01], false],
        ["long-form sequence length", [0x30, 0x81, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01], false],
        ["34-byte integer", [0x30, 0x25, 0x02, 0x22, ...new Array(34).fill(0x01), 0x02, 0x01, 0x01], false],
        ["33-byte integer with prefix", [0x30, 0x26, 0x02, 0x21, 0x00, ...new Array(32).fill(0xff), 0x02, 0x01, 0x01], true],
        ["not a SEQUENCE", [0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01], false],
        ["missing s", [0x30, 0x03, 0x02, 0x01, 0x01], false],
        ["empty", [], false]
    ];
    for (const [name, bytes, expected] of cases) {
        it(`${name}: ${expected}`, () => {
            expect(isDerEcdsaSignature(Uint8Array.from(bytes))).toBe(expected);
        });
    }

    it("rejects non-Uint8Array values", () => {
        expect(isDerEcdsaSignature([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01])).toBe(false);
        expect(isDerEcdsaSignature(null)).toBe(false);
        expect(isDerEcdsaSignature("0x30")).toBe(false);
    });

    it("accepts every DER signature produced by Node for 1000 random messages", () => {
        const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        for (let i = 0; i < 1000; i++) {
            const message = createHash("sha256").update(String(i)).digest();
            const der = new Uint8Array(sign("sha256", message, { key: pair.privateKey, dsaEncoding: "der" }));
            expect(isDerEcdsaSignature(der)).toBe(true);
        }
    });
});
