import { readFileSync } from "node:fs";
import { createHash, generateKeyPairSync, sign as nodeSign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildAttestationObject, buildAuthenticatorData } from "../../passkeys/authData";
import { encodeEs256CoseKey } from "../../passkeys/cose";
import { cborEncode } from "../../passkeys/cbor";
import { base64urlDecode, base64urlEncode } from "../../passkeys/base64url";
import {
    flagsAreValid,
    SIGNATURE_INVALID,
    verifyAssertResult,
    verifyCreateResult,
    type VerifiedAssertion,
    type VerifyEs256
} from "../../background/passkeys/serverResultVerification";
import { parseAuthenticatorData } from "../../passkeys/authData";
import { Op } from "../../passkeys/messages";
import {
    ASSERT_COSE_KEY,
    ASSERT_KEY_PAIR,
    assertionReply,
    bytesOf,
    createReply,
    enc,
    rpIdHashSync,
    sha256,
    signAssertion,
    TEST_CLIENT_DATA_JSON
} from "./harness/backgroundHarness";
import { verifyEs256WithWebCrypto } from "../../background/passkeys/webCryptoVerifier";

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
        // ECDSA uses a random nonce, so the reply is built once and compared with itself.
        const reply = good();
        const v = await verifyAssertResult(reply, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto);
        expect(v).not.toBeNull();
        expect(v).not.toBe(SIGNATURE_INVALID);
        expect((v as VerifiedAssertion).signature).toBe(reply.signature);
    });

    it("accepts a reply without userHandle as null (KeePassRPC's serialiser leaves null members out)", async () => {
        const reply: any = { ...good() };
        delete reply.userHandle;
        const v = await verifyAssertResult(reply, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto);
        expect(v).not.toBeNull();
        expect((v as VerifiedAssertion).userHandle).toBeNull();
    });

    it("SI-5: rejects an rpIdHash for another RP", async () => {
        const reply = assertionReply("other.example.com", CRED, UP, 0);
        expect(await verifyAssertResult(reply, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("SI-19c: rejects UV set", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | UV, 0), RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("F-28: rejects the reserved bits and AT on an assertion", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | RFU1, 0), RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | RFU2, 0), RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP | AT, 0), RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("9.1: rejects a non-zero counter", async () => {
        expect(await verifyAssertResult(assertionReply(RP, CRED, UP, 7), RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("F-28: rejects authenticatorData of any length other than 37 bytes", async () => {
        const reply = good();
        const longer = { ...reply, authenticatorData: enc(new Uint8Array([...base64urlDecode(reply.authenticatorData, 37, 37), 0])) };
        expect(await verifyAssertResult(longer, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("F-14: rejects a credential id that differs from the approved candidate (compared as bytes)", async () => {
        const reply = assertionReply(RP, bytesOf(32, 99), UP, 0);
        expect(await verifyAssertResult(reply, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("F-14: a padded or otherwise non-canonical credential id never matches", async () => {
        const reply = good();
        expect(await verifyAssertResult({ ...reply, credentialId: reply.credentialId + "=" }, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("F-28: rejects a malformed DER signature", async () => {
        const reply = good();
        const bad = { ...reply, signature: base64urlEncode(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01)) };
        expect(await verifyAssertResult(bad, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
    });

    it("10.2: a user handle is returned only when it is canonical base64url of 1..64 bytes", async () => {
        const reply = good();
        const v = await verifyAssertResult({ ...reply, userHandle: enc(bytesOf(8, 5)) }, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto);
        expect((v as VerifiedAssertion).userHandle).toBe(enc(bytesOf(8, 5)));
        expect(await verifyAssertResult({ ...reply, userHandle: "" }, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
        expect(await verifyAssertResult({ ...reply, userHandle: enc(bytesOf(65, 5)) }, RP, CRED, sha256, TEST_CLIENT_DATA_JSON, verifyEs256WithWebCrypto)).toBeNull();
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

// ---- Option B: the extension verifies the assertion signature (contract steps 1-6) ----------------

function coseOf(publicKey: KeyObject): Uint8Array {
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    return encodeEs256CoseKey(new Uint8Array(Buffer.from(jwk.x, "base64url")), new Uint8Array(Buffer.from(jwk.y, "base64url"))) as Uint8Array;
}

describe("Option B: verifyAssertResult signature check", () => {
    const CD = TEST_CLIENT_DATA_JSON;
    const good = () => assertionReply(RP, CRED, UP, 0, CD, ASSERT_KEY_PAIR.privateKey);
    const verify = (reply: any, clientDataJSON = CD, verifier: VerifyEs256 = verifyEs256WithWebCrypto) =>
        verifyAssertResult(reply, RP, CRED, sha256, clientDataJSON, verifier);

    it("Option B: accepts a signature made with Node crypto.sign over authData || SHA-256(clientDataJSON), for fresh P-256 keys", async () => {
        for (let i = 0; i < 3; i++) {
            const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
            const authData = new Uint8Array([...rpIdHashSync(RP), UP, 0, 0, 0, 0]);
            const message = Buffer.concat([Buffer.from(authData), createHash("sha256").update(CD, "utf8").digest()]);
            const der = new Uint8Array(nodeSign("sha256", message, { key: pair.privateKey, dsaEncoding: "der" }));
            const reply = {
                credentialId: enc(CRED),
                authenticatorData: enc(authData),
                signature: enc(der),
                userHandle: null,
                credentialPublicKey: enc(coseOf(pair.publicKey))
            };
            const v = await verify(reply);
            expect(v).not.toBe(SIGNATURE_INVALID);
            expect((v as VerifiedAssertion).signature).toBe(reply.signature);
        }
    });

    it("Option B: accepts the shared WebAuthn get vectors in passkey-vectors.json", async () => {
        const fixture = JSON.parse(readFileSync(new URL("./fixtures/passkey-vectors.json", import.meta.url), "utf8"));
        const gets = fixture.vectors.filter((v: any) => v.op === "get");
        expect(gets.length).toBeGreaterThanOrEqual(2);
        for (const v of gets) {
            const reply = {
                credentialId: enc(CRED),
                authenticatorData: base64urlEncode(Uint8Array.from(v.authenticatorData.match(/../g).map((h: string) => parseInt(h, 16)))),
                signature: base64urlEncode(Uint8Array.from(v.signatureDer.match(/../g).map((h: string) => parseInt(h, 16)))),
                userHandle: null,
                credentialPublicKey: base64urlEncode(Uint8Array.from(fixture.key.coseKey.match(/../g).map((h: string) => parseInt(h, 16))))
            };
            const vectorRp = v.rpId;
            const outcome = await verifyAssertResult(reply, vectorRp, CRED, sha256, v.clientDataJSON, verifyEs256WithWebCrypto);
            expect(outcome, v.name).not.toBeNull();
            expect(outcome, v.name).not.toBe(SIGNATURE_INVALID);
        }
    });

    it("Option B: refuses a signature with one bit flipped inside r", async () => {
        const reply: any = good();
        const sig = base64urlDecode(reply.signature, 8, 72);
        sig[3 + sig[3]] ^= 0x01; // the last byte of r; the low bit keeps the DER shape valid
        reply.signature = enc(sig);
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses a signature made by a different key than the one reported", async () => {
        const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
        const reply = assertionReply(RP, CRED, UP, 0, CD, other.privateKey, ASSERT_COSE_KEY);
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses when the signed data differs (another clientDataJSON)", async () => {
        const reply = good();
        expect(await verify(reply, CD.replace("AAAA", "BBBB"))).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses when the COSE key has a flipped byte in x (off the curve or a different key)", async () => {
        const reply: any = good();
        const cose = base64urlDecode(reply.credentialPublicKey, 77, 77);
        cose[10] ^= 0x01; // first byte of x
        reply.credentialPublicKey = enc(cose);
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses a missing credentialPublicKey", async () => {
        const reply: any = good();
        delete reply.credentialPublicKey;
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses a credentialPublicKey of 76 bytes", async () => {
        const reply: any = good();
        reply.credentialPublicKey = enc(base64urlDecode(reply.credentialPublicKey, 77, 77).slice(0, 76));
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses a 77-byte COSE key whose labels are not in canonical order", async () => {
        const reply: any = good();
        const c = base64urlDecode(reply.credentialPublicKey, 77, 77);
        // Same entries and length, with the kty and alg pairs swapped: parses as ES256 but is not canonical.
        const swapped = Uint8Array.of(0xa5, 0x03, 0x26, 0x01, 0x02, ...c.slice(5));
        expect(swapped.length).toBe(77);
        reply.credentialPublicKey = enc(swapped);
        expect(await verify(reply)).toBe(SIGNATURE_INVALID);
    });

    it("Option B: refuses when the verifier resolves false, and when it throws", async () => {
        expect(await verify(good(), CD, async () => false)).toBe(SIGNATURE_INVALID);
        expect(await verify(good(), CD, async () => {
            throw new Error("verifier failure");
        })).toBe(SIGNATURE_INVALID);
    });

    it("Option B: hands the verifier the SPKI, the raw r || s and authData || SHA-256(clientDataJSON)", async () => {
        const seen: Uint8Array[] = [];
        const capture: VerifyEs256 = async (spki, raw, data) => {
            seen.push(spki, raw, data);
            return true;
        };
        const reply = good();
        const v = await verify(reply, CD, capture);
        expect(v).not.toBe(SIGNATURE_INVALID);
        const [spki, raw, data] = seen;
        expect(spki.length).toBe(91);
        expect(Array.from(spki.slice(0, 4))).toEqual([0x30, 0x59, 0x30, 0x13]);
        expect(raw.length).toBe(64);
        const authData = base64urlDecode(reply.authenticatorData, 37, 37);
        expect(Array.from(data.slice(0, 37))).toEqual(Array.from(authData));
        expect(Array.from(data.slice(37))).toEqual(Array.from(createHash("sha256").update(CD, "utf8").digest()));
    });

    it("Option B: an existing check that fails is still null, not SIGNATURE_INVALID", async () => {
        const reply = assertionReply("other.example.com", CRED, UP, 0, CD, ASSERT_KEY_PAIR.privateKey);
        expect(await verify(reply)).toBeNull();
    });
});
