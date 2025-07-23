// Generates src/tests/passkeys/fixtures/passkey-vectors.json, the shared test vectors for the
// extension (src/tests/passkeys/vectors.test.ts) and the KeePassRPC server tests (copied by hand to
// KeePassRPCTest/fixtures/ by the server worker). Run manually:
//
//   npx tsx scripts/generatePasskeyVectors.ts          # writes the file; refuses to overwrite it
//   npx tsx scripts/generatePasskeyVectors.ts --force  # regenerates it (changes signatureDer values)
//
// Everything in the file is a pure function of the fixed inputs below, except `signatureDer`: Node's
// ECDSA signing uses a random nonce, so each run gives new signatures. Each run's signatures are checked
// by node:crypto before the file is written. Test key: the private scalar is public test data and must
// never be used outside tests.

import { createHash, createPrivateKey, createPublicKey, createECDH, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { base64urlEncode } from "../src/passkeys/base64url";
import { buildAuthenticatorData, buildAttestationObject, FLAG_AT, FLAG_BE, FLAG_BS, FLAG_UP } from "../src/passkeys/authData";
import { buildClientDataJSON } from "../src/passkeys/clientData";
import { encodeEs256CoseKey, spkiFromCose } from "../src/passkeys/cose";

const here = dirname(fileURLToPath(import.meta.url));
const OUTPUT = resolve(here, "../src/tests/passkeys/fixtures/passkey-vectors.json");

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const sha256 = (data: Uint8Array | string) => new Uint8Array(createHash("sha256").update(data).digest());
const fixed = (label: string) => sha256(label);

// Test key: the scalar is SHA-256 of a label, which is below the P-256 order with overwhelming probability.
// The generator asserts this and derives the public point with Node's ECDH implementation.
const D = fixed("kee passkey vectors: test key 1");
const ecdh = createECDH("prime256v1");
ecdh.setPrivateKey(Buffer.from(D));
const point = new Uint8Array(ecdh.getPublicKey(undefined, "uncompressed"));
const X = point.slice(1, 33);
const Y = point.slice(33, 65);
const privateKey = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: base64urlEncode(D), x: base64urlEncode(X), y: base64urlEncode(Y) },
    format: "jwk"
});
const publicKey = createPublicKey(privateKey);

const CHALLENGE = base64urlEncode(fixed("kee passkey vectors: challenge"));
const CREDENTIAL_ID = fixed("kee passkey vectors: credential id");
const AAGUID = new Uint8Array(16);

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
    [extra: string]: unknown;
}

function clientDataFor(op: "create" | "get", origin: string): string {
    const text = buildClientDataJSON(op, CHALLENGE, origin);
    if (text === null) throw new Error(`clientDataJSON refused for ${origin}`);
    return text;
}

function assertionVector(name: string, rpId: string, origin: string, flagsByte: number): Vector {
    const rpIdHash = sha256(rpId);
    const authData = buildAuthenticatorData({ rpIdHash, flagsByte, signCount: 0, attested: null });
    const clientDataJSON = clientDataFor("get", origin);
    const clientDataHash = sha256(clientDataJSON);
    const signedData = new Uint8Array([...authData, ...clientDataHash]);
    const signatureDer = new Uint8Array(sign("sha256", signedData, { key: privateKey, dsaEncoding: "der" }));
    if (!verify("sha256", signedData, { key: publicKey, dsaEncoding: "der" }, signatureDer)) {
        throw new Error(`generated assertion ${name} does not verify`);
    }
    return {
        name,
        op: "get",
        rpId,
        origin,
        challenge: CHALLENGE,
        flagsByte,
        signCount: 0,
        clientDataJSON,
        clientDataHash: hex(clientDataHash),
        authenticatorData: hex(authData),
        signedData: hex(signedData),
        signatureDer: hex(signatureDer),
        verifiesWith: "node:crypto verify, sha256, dsaEncoding der, public key from key.spkiDer"
    };
}

function creationVector(name: string, rpId: string, origin: string): Vector {
    const coseKey = encodeEs256CoseKey(X, Y);
    if (coseKey === null) throw new Error("COSE key encoding failed");
    const flagsByte = FLAG_UP | FLAG_AT | FLAG_BE | FLAG_BS;
    const authData = buildAuthenticatorData({
        rpIdHash: sha256(rpId),
        flagsByte,
        signCount: 0,
        attested: { aaguid: AAGUID, credentialId: CREDENTIAL_ID, coseKey }
    });
    if (authData === null) throw new Error("authenticatorData build failed");
    const clientDataJSON = clientDataFor("create", origin);
    const attestationObject = buildAttestationObject(authData);
    return {
        name,
        op: "create",
        rpId,
        origin,
        challenge: CHALLENGE,
        flagsByte,
        signCount: 0,
        clientDataJSON,
        clientDataHash: hex(sha256(clientDataJSON)),
        authenticatorData: hex(authData),
        signedData: "",
        credentialId: hex(CREDENTIAL_ID),
        coseKey: hex(coseKey),
        attestationObject: hex(attestationObject),
        publicKeyDer: hex(spkiFromCose(coseKey) ?? new Uint8Array(0))
    };
}

function buildDocument() {
    const spki = publicKey.export({ format: "der", type: "spki" });
    const coseKey = encodeEs256CoseKey(X, Y);
    if (!coseKey || !spkiFromCose(coseKey) || !Buffer.from(spkiFromCose(coseKey)).equals(spki)) {
        throw new Error("SPKI derived from the COSE key does not equal Node's SPKI export");
    }
    return {
        schema: "kee.passkey-vectors/1",
        generatedBy: "scripts/generatePasskeyVectors.ts",
        regenerate: "npx tsx scripts/generatePasskeyVectors.ts --force",
        copiedTo: "KeePassRPCTest/fixtures/passkey-vectors.json (by the server worker)",
        description:
            "Fixed WebAuthn ES256 vectors. Byte values are lowercase hex; strings are JSON strings; challenge is base64url. " +
            "Every field except signatureDer is a pure function of the inputs in this generator. signatureDer is ECDSA with a random nonce, " +
            "so it changes on each --force run; verify it, do not compare it.",
        key: {
            curve: "P-256",
            note: "Public test key. The private scalar is test data and must not be used outside tests.",
            d: hex(D),
            x: hex(X),
            y: hex(Y),
            spkiDer: hex(spki),
            coseKey: hex(coseKey)
        },
        vectors: [
            assertionVector("assertion-login-example", "example.com", "https://login.example.com", FLAG_UP | FLAG_BE | FLAG_BS),
            assertionVector("assertion-no-backup-flags", "example.com", "https://example.com", FLAG_UP),
            creationVector("create-example", "example.com", "https://login.example.com"),
            creationVector("create-localhost-port", "localhost", "http://localhost:3000")
        ]
    };
}

function main(): void {
    const force = process.argv.includes("--force");
    if (existsSync(OUTPUT) && !force) {
        process.stderr.write(`${OUTPUT} exists; re-run with --force to regenerate it.\n`);
        process.exitCode = 1;
        return;
    }
    mkdirSync(dirname(OUTPUT), { recursive: true });
    writeFileSync(OUTPUT, JSON.stringify(buildDocument(), null, 2) + "\n", "utf8");
    process.stdout.write(`wrote ${OUTPUT}\n`);
}

main();
