import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    buildAttestationObject,
    buildAuthenticatorData,
    isDerEcdsaSignature,
    parseAttestationObject,
    parseAuthenticatorData
} from "../../passkeys/authData";
import { buildClientDataJSON } from "../../passkeys/clientData";
import { spkiFromCose } from "../../passkeys/cose";
import { bytesEqual } from "../../passkeys/base64url";

interface Vector {
    name: string;
    op: "create" | "get";
    rpId: string;
    origin: string;
    challenge: string;
    flagsByte: number;
    signCount: number;
    clientDataJSON: string;
    clientDataHash: string;
    authenticatorData: string;
    signedData: string;
    signatureDer?: string;
    credentialId?: string;
    coseKey?: string;
    attestationObject?: string;
    publicKeyDer?: string;
}

interface Fixture {
    schema: string;
    key: { spkiDer: string; coseKey: string };
    vectors: Vector[];
}

const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/passkey-vectors.json", import.meta.url), "utf8"));
const bytesOf = (hex: string) => (hex === "" ? new Uint8Array(0) : Uint8Array.from(hex.match(/../g).map(b => parseInt(b, 16))));
const sha256 = (data: Uint8Array | string) => new Uint8Array(createHash("sha256").update(data).digest());
const AAGUID = new Uint8Array(16);

describe("passkey-vectors.json: self-description", () => {
    it("has the expected schema and key material", () => {
        expect(fixture.schema).toBe("kee.passkey-vectors/1");
        expect(fixture.vectors.length).toBeGreaterThanOrEqual(4);
    });

    it("the COSE key derives exactly the SPKI recorded next to it, and Node imports that SPKI", () => {
        const spki = bytesOf(fixture.key.spkiDer);
        expect(spkiFromCose(bytesOf(fixture.key.coseKey))).toEqual(spki);
        expect(createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" }).asymmetricKeyType).toBe("ec");
    });

    it("has unique vector names", () => {
        const names = fixture.vectors.map(v => v.name);
        expect(new Set(names).size).toBe(names.length);
    });
});

describe.each(fixture.vectors.map(v => [v.name, v] as const))("vector %s", (_name, v) => {
    it("clientDataJSON is rebuilt byte for byte from its inputs", () => {
        expect(buildClientDataJSON(v.op, v.challenge, v.origin)).toBe(v.clientDataJSON);
        expect(bytesEqual(sha256(v.clientDataJSON), bytesOf(v.clientDataHash))).toBe(true);
    });

    it("authenticatorData starts with SHA-256 of the RP ID and carries the recorded flags and counter", () => {
        const authData = bytesOf(v.authenticatorData);
        const parsed = parseAuthenticatorData(authData);
        expect(parsed).not.toBeNull();
        expect(bytesEqual(parsed.rpIdHash, sha256(v.rpId))).toBe(true);
        expect(parsed.flagsByte).toBe(v.flagsByte);
        expect(parsed.signCount).toBe(v.signCount);
        expect(parsed.flags.uv).toBe(false);
        expect(parsed.flags.ed).toBe(false);
    });

    it("authenticatorData is rebuilt byte for byte from the recorded fields", () => {
        const attested = v.op === "create"
            ? { aaguid: AAGUID, credentialId: bytesOf(v.credentialId), coseKey: bytesOf(v.coseKey) }
            : null;
        const rebuilt = buildAuthenticatorData({
            rpIdHash: sha256(v.rpId),
            flagsByte: v.flagsByte,
            signCount: v.signCount,
            attested
        });
        expect(rebuilt).not.toBeNull();
        expect(bytesEqual(rebuilt, bytesOf(v.authenticatorData))).toBe(true);
    });

    if (v.op === "get") {
        it("the DER signature verifies with Node crypto over authenticatorData || SHA-256(clientDataJSON)", () => {
            const key = createPublicKey({ key: Buffer.from(bytesOf(fixture.key.spkiDer)), format: "der", type: "spki" });
            const signature = bytesOf(v.signatureDer);
            expect(isDerEcdsaSignature(signature)).toBe(true);
            const signed = bytesOf(v.signedData);
            expect(bytesEqual(signed.slice(0, signed.length - 32), bytesOf(v.authenticatorData))).toBe(true);
            expect(verify("sha256", signed, { key, dsaEncoding: "der" }, Buffer.from(signature))).toBe(true);
        });

        it("a one-bit change to authenticatorData makes the signature fail", () => {
            const key = createPublicKey({ key: Buffer.from(bytesOf(fixture.key.spkiDer)), format: "der", type: "spki" });
            const signed = bytesOf(v.signedData);
            signed[0] ^= 0x01;
            expect(verify("sha256", signed, { key, dsaEncoding: "der" }, Buffer.from(bytesOf(v.signatureDer)))).toBe(false);
        });
    }

    if (v.op === "create") {
        it("the attestation object is rebuilt byte for byte and parses back to the same authData", () => {
            const authData = bytesOf(v.authenticatorData);
            expect(bytesEqual(buildAttestationObject(authData), bytesOf(v.attestationObject))).toBe(true);
            const parsed = parseAttestationObject(bytesOf(v.attestationObject));
            expect(parsed).not.toBeNull();
            expect(parsed.fmt).toBe("none");
            expect(bytesEqual(parsed.authData, authData)).toBe(true);
        });

        it("the public key to hand to the page is the SPKI of the COSE key", () => {
            expect(spkiFromCose(bytesOf(v.coseKey))).toEqual(bytesOf(v.publicKeyDer));
        });
    }
});
