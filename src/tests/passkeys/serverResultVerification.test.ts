import { describe, expect, it } from "vitest";
import { buildAttestationObject, buildAuthenticatorData } from "../../passkeys/authData";
import { encodeEs256CoseKey } from "../../passkeys/cose";
import { cborEncode } from "../../passkeys/cbor";
import { base64urlDecode, base64urlEncode } from "../../passkeys/base64url";
import { verifyAssertResult, verifyCreateResult, flagsAreValid } from "../../background/passkeys/serverResultVerification";
import { parseAuthenticatorData } from "../../passkeys/authData";
import { Op } from "../../passkeys/messages";
import { bytesOf, enc, rpIdHashSync, sha256, createReply, assertionReply } from "./harness/backgroundHarness";

const RP = "login.example.com";
const CRED = bytesOf(32, 42);
const UP = 0x01;
const UV = 0x04;
const RFU1 = 0x02;
const RFU2 = 0x20;
const AT = 0x40;
const BE = 0x08;
const BS = 0x10;

function createFor(flags: number, opts: { signCount?: number; aaguid?: Uint8Array; rpId?: string; credentialId?: Uint8Array } = {}) {
    return createReply(opts.rpId ?? RP, opts.credentialId ?? CRED, flags, opts.signCount ?? 0, opts.aaguid ?? bytesOf(16, 0));
}

describe("verifyCreateResult (SI-5, SI-19c, F-28, 10.1)", () => {
    it("accepts a well-formed create reply and returns the page-bound fields", async () => {
        const reply = createFor(UP | AT | BE | BS);
        const v = await verifyCreateResult(reply, RP, sha256);
        expect(v).not.toBeNull();
        expect(v.credentialId).toEqual(CRED);
        expect(v.publicKey.length).toBeGreaterThan(0);
        expect(base64urlDecode(v.publicKey, 91, 91)).not.toBeNull();
    });

    it("SI-5: rejects a reply whose rpIdHash is for another RP ID", async () => {
        const reply = createFor(UP | AT | BE | BS, { rpId: "other.example.com" });
        expect(await verifyCreateResult(reply, RP, sha256)).toBeNull();
    });

    it("SI-19c: rejects UV set (the server must never claim UV in v1)", async () => {
        expect(await verifyCreateResult(createFor(UP | UV | AT | BE), RP, sha256)).toBeNull();
    });

    it("SI-19c: rejects user presence cleared", async () => {
        expect(await verifyCreateResult(createFor(AT | BE), RP, sha256)).toBeNull();
    });

    it("F-28: rejects the reserved bits 0x02 and 0x20", async () => {
        expect(await verifyCreateResult(createFor(UP | AT | BE | RFU1), RP, sha256)).toBeNull();
        expect(await verifyCreateResult(createFor(UP | AT | BE | RFU2), RP, sha256)).toBeNull();
    });

    it("F-28: rejects backup state without backup eligibility (BS implies BE)", async () => {
        expect(await verifyCreateResult(createFor(UP | AT | BS), RP, sha256)).toBeNull();
        expect(await verifyCreateResult(createFor(UP | AT | BE | BS), RP, sha256)).not.toBeNull();
    });

    it("SI-19c: rejects attested-credential flag missing on create", async () => {
        // Attested data present but AT clear: the builder refuses this, so the bytes are assembled by hand.
        const coseKey = encodeEs256CoseKey(bytesOf(32, 3), bytesOf(32, 4)) as Uint8Array;
        const header = new Uint8Array([...rpIdHashSync(RP), UP | BE, 0, 0, 0, 0, ...bytesOf(16, 0), 0, CRED.length]);
        const authData = new Uint8Array([...header, ...CRED, ...coseKey]);
        const att = enc(buildAttestationObject(authData));
        expect(await verifyCreateResult({ credentialId: enc(CRED), attestationObject: att }, RP, sha256)).toBeNull();
    });

    it("SI-19c / 9.1: rejects a non-zero signature counter on create", async () => {
        expect(await verifyCreateResult(createFor(UP | AT | BE, { signCount: 1 }), RP, sha256)).toBeNull();
    });

    it("F-28: rejects a non-zero AAGUID", async () => {
        expect(await verifyCreateResult(createFor(UP | AT | BE, { aaguid: bytesOf(16, 1) }), RP, sha256)).toBeNull();
    });

    it("F-28: rejects a credential id in the reply that differs from the one in the attested data", async () => {
        const reply = createFor(UP | AT | BE);
        const other = { ...reply, credentialId: enc(bytesOf(32, 43)) };
        expect(await verifyCreateResult(other, RP, sha256)).toBeNull();
    });

    it("F-28: rejects a credential id shorter than 16 bytes", async () => {
        const reply = createFor(UP | AT | BE, { credentialId: bytesOf(8, 42) });
        expect(await verifyCreateResult(reply, RP, sha256)).toBeNull();
    });

    it("F-14: rejects a credential id spelled with padding (not canonical base64url)", async () => {
        const reply = createFor(UP | AT | BE);
        expect(await verifyCreateResult({ ...reply, credentialId: reply.credentialId + "=" }, RP, sha256)).toBeNull();
    });

    it("9.2 / SI-5: rejects an attestation format other than \"none\"", async () => {
        const coseKey = encodeEs256CoseKey(bytesOf(32, 3), bytesOf(32, 4)) as Uint8Array;
        const authData = buildAuthenticatorData({ rpIdHash: rpIdHashSync(RP), flagsByte: UP | AT | BE, signCount: 0, attested: { aaguid: bytesOf(16, 0), credentialId: CRED, coseKey } }) as Uint8Array;
        const packed = cborEncode(new Map<string, unknown>([["fmt", "packed"], ["attStmt", new Map()], ["authData", authData]]) as never);
        expect(await verifyCreateResult({ credentialId: enc(CRED), attestationObject: enc(packed) }, RP, sha256)).toBeNull();
    });

    it("SI-5 / F-28: rejects a COSE key that is not ES256 P-256 (wrong alg)", async () => {
        const badKey = cborEncode(new Map<number, unknown>([[1, 2], [3, -257], [-1, 1], [-2, bytesOf(32, 3)], [-3, bytesOf(32, 4)]]) as never);
        const authData = buildAuthenticatorData({ rpIdHash: rpIdHashSync(RP), flagsByte: UP | AT | BE, signCount: 0, attested: { aaguid: bytesOf(16, 0), credentialId: CRED, coseKey: badKey } }) as Uint8Array;
        const att = buildAttestationObject(authData);
        expect(await verifyCreateResult({ credentialId: enc(CRED), attestationObject: enc(att) }, RP, sha256)).toBeNull();
    });

    it("F-28: rejects trailing bytes after the COSE key", async () => {
        const coseKey = encodeEs256CoseKey(bytesOf(32, 3), bytesOf(32, 4)) as Uint8Array;
        const authData = buildAuthenticatorData({ rpIdHash: rpIdHashSync(RP), flagsByte: UP | AT | BE, signCount: 0, attested: { aaguid: bytesOf(16, 0), credentialId: CRED, coseKey } }) as Uint8Array;
        const withTrailer = new Uint8Array([...authData, 0x00]);
        expect(parseAuthenticatorData(withTrailer)).toBeNull();
        expect(await verifyCreateResult({ credentialId: enc(CRED), attestationObject: enc(buildAttestationObject(withTrailer)) }, RP, sha256)).toBeNull();
    });
});

describe("verifyAssertResult (SI-5, SI-19c, F-14, F-28, 10.2)", () => {
    const good = () => assertionReply(RP, CRED, UP, 0);

    it("accepts a well-formed assertion for the approved credential", async () => {
        const v = await verifyAssertResult(good(), RP, CRED, sha256);
        expect(v).not.toBeNull();
        expect(v.signature).toBe(good().signature);
    });

    it("SI-5: rejects an rpIdHash for another RP", async () => {
        const reply = assertionReply("other.example.com", CRED, UP, 0);
        expect(await verifyAssertResult(reply, RP, CRED, sha256)).toBeNull();
    });

    it("SI-19c: rejects UV set", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | UV, 0), RP, CRED, sha256)).toBeNull();
    });

    it("F-28: rejects the reserved bits and AT on an assertion", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | RFU1, 0), RP, CRED, sha256)).toBeNull();
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | RFU2, 0), RP, CRED, sha256)).toBeNull();
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | AT, 0), RP, CRED, sha256)).toBeNull();
    });

    it("9.1: rejects a non-zero counter", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP, 7), RP, CRED, sha256)).toBeNull();
    });

    it("F-28: rejects authenticatorData of any length other than 37 bytes", async () => {
        const reply = good();
        const longer = { ...reply, authenticatorData: enc(new Uint8Array([...base64urlDecode(reply.authenticatorData, 37, 37), 0])) };
        expect(await verifyAssertResult(longer, RP, CRED, sha256)).toBeNull();
    });

    it("F-14: rejects a credential id that differs from the approved candidate (compared as bytes)", async () => {
        const reply = assertionReply(RP, bytesOf(32, 99), UP, 0);
        expect(await verifyAssertResult(reply, RP, CRED, sha256)).toBeNull();
    });

    it("F-14: a padded or otherwise non-canonical credential id never matches", async () => {
        const reply = good();
        expect(await verifyAssertResult({ ...reply, credentialId: reply.credentialId + "=" }, RP, CRED, sha256)).toBeNull();
    });

    it("F-28: rejects a malformed DER signature", async () => {
        const reply = good();
        const bad = { ...reply, signature: base64urlEncode(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01)) };
        expect(await verifyAssertResult(bad, RP, CRED, sha256)).toBeNull();
    });

    it("10.2: a user handle is returned only when it is canonical base64url of 1..64 bytes", async () => {
        const reply = good();
        expect((await verifyAssertResult({ ...reply, userHandle: enc(bytesOf(8, 5)) }, RP, CRED, sha256)).userHandle).toBe(enc(bytesOf(8, 5)));
        expect(await verifyAssertResult({ ...reply, userHandle: "" }, RP, CRED, sha256)).toBeNull();
        expect(await verifyAssertResult({ ...reply, userHandle: enc(bytesOf(65, 5)) }, RP, CRED, sha256)).toBeNull();
    });
});

describe("flagsAreValid (SI-19c, F-28)", () => {
    const parsed = (flagsByte: number) => parseAuthenticatorData(new Uint8Array([...rpIdHashSync(RP), flagsByte, 0, 0, 0, 0]));
    it("accepts UP alone for an assertion and rejects it for create (no attested data)", () => {
        expect(flagsAreValid(parsed(UP), Op.Get)).toBe(true);
        expect(flagsAreValid(parsed(UP), Op.Create)).toBe(false);
    });
    it("rejects UV, reserved bits and BS without BE on either operation", () => {
        expect(flagsAreValid(parsed(UP | UV), Op.Get)).toBe(false);
        expect(flagsAreValid(parsed(UP | RFU1), Op.Get)).toBe(false);
        expect(flagsAreValid(parsed(UP | BS), Op.Get)).toBe(false);
    });
});
