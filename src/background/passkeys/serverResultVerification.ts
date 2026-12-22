// Verifies the server's replies before anything is released to the page (PASSKEYS_PLAN 10.1, 10.2,
// SI-5, SI-19c, F-14, F-15, F-28). Pure apart from the injected SHA-256. A failing reply is refused
// as a whole: every function here returns null rather than a partly valid result.

import { base64urlDecode, base64urlEncode, bytesEqual } from "../../passkeys/base64url";
import { parseAttestationObject, parseAuthenticatorData, isDerEcdsaSignature, derEcdsaToRaw, type ParsedAuthenticatorData } from "../../passkeys/authData";
import { encodeEs256CoseKey, parseEs256CoseKey, spkiFromCose } from "../../passkeys/cose";
import { concatBytes } from "../../passkeys/cbor";
import { RESULT_BLOB_MAX_BYTES } from "../../passkeys/constants";
import { Op } from "../../passkeys/messages";

export type Digest = (data: Uint8Array) => Promise<Uint8Array>;

// Verifies an ES256 signature: SPKI of the P-256 key, raw r || s, and the signed bytes. Resolves to
// false for a bad signature. The real one uses WebCrypto (webCryptoVerifier.ts).
export type VerifyEs256 = (spki: Uint8Array, rawSignature: Uint8Array, data: Uint8Array) => Promise<boolean>;

// Returned by verifyAssertResult when every existing check passed but the extension's own signature
// check (Option B) refused the reply. Other refusals stay null, as before.
export const SIGNATURE_INVALID = "signature-invalid";
export type AssertOutcome = VerifiedAssertion | typeof SIGNATURE_INVALID | null;

// Minimum and maximum credential id lengths the server may return (14.2 and 10.1).
const CREATE_CREDENTIAL_ID_MIN = 16;
const CREDENTIAL_ID_MAX = 1023;
const USER_HANDLE_MAX = 64;
const SIGNATURE_MIN = 8;
const SIGNATURE_MAX = 72;
const ASSERTION_AUTH_DATA_LENGTH = 37;
const ZERO_AAGUID = new Uint8Array(16);
// Length of the canonical ES256 COSE_Key: A5 01 02 03 26 20 01 21 58 20 <x> 22 58 20 <y>.
const COSE_KEY_LENGTH = 77;

export interface VerifiedCreate {
    credentialId: Uint8Array;
    attestationObject: string;
    authenticatorData: string;
    publicKey: string;
}

export interface VerifiedAssertion {
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
}

// The flag rules of SI-19c and F-28 that apply to both operations: user presence always, user
// verification never, reserved bits zero, backup state implies backup eligibility.
// F4: a conditional create (an automatic upgrade of an existing entry) has UP unset, and only that case may. Every
// other create and every get must have UP set.
export function flagsAreValid(ad: ParsedAuthenticatorData, op: Op, conditionalCreate = false): boolean {
    const f = ad.flags;
    const presenceOk = conditionalCreate ? !f.up : f.up;
    if (!presenceOk || f.uv || f.rfu1 || f.rfu2 || f.ed) return false;
    if (f.bs && !f.be) return false;
    return f.at === (op === Op.Create);
}

// Strict encoding of the rpIdHash comparison: SHA-256 of the UTF-8 RP ID the background captured.
async function rpIdHashMatches(ad: ParsedAuthenticatorData, rpId: string, digest: Digest): Promise<boolean> {
    const expected = await digest(new TextEncoder().encode(rpId));
    return bytesEqual(expected, ad.rpIdHash);
}

function parseCreateAuthData(attestationObject: string): { authData: Uint8Array; ad: ParsedAuthenticatorData } | null {
    const attBytes = base64urlDecode(attestationObject, 1, RESULT_BLOB_MAX_BYTES);
    if (!attBytes) return null;
    const att = parseAttestationObject(attBytes);
    if (!att) return null;
    const ad = parseAuthenticatorData(att.authData);
    if (!ad || !ad.attested) return null;
    return { authData: att.authData, ad };
}

// Checks an attestation object returned for create (SI-5, 10.1 background asserts, F-28).
export async function verifyCreateResult(
    res: { credentialId: string; attestationObject: string },
    rpId: string,
    digest: Digest,
    conditionalCreate = false
): Promise<VerifiedCreate | null> {
    const parsed = parseCreateAuthData(res.attestationObject);
    if (!parsed) return null;
    const { authData, ad } = parsed;
    if (!flagsAreValid(ad, Op.Create, conditionalCreate) || ad.signCount !== 0) return null;
    if (!bytesEqual(ad.attested.aaguid, ZERO_AAGUID)) return null;
    const credentialId = base64urlDecode(res.credentialId, CREATE_CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX);
    if (!credentialId || !bytesEqual(credentialId, ad.attested.credentialId)) return null;
    const spki = spkiFromCose(ad.attested.coseKey);
    if (!spki) return null;
    if (!(await rpIdHashMatches(ad, rpId, digest))) return null;
    return {
        credentialId,
        attestationObject: res.attestationObject,
        authenticatorData: base64urlEncode(authData),
        publicKey: base64urlEncode(spki)
    };
}

// Checks an assertion returned for get. `expectedCredentialId` is the candidate the user approved (F-14).
// `clientDataJSON` is the string the extension built for this request, never anything from the server.
export async function verifyAssertResult(
    res: { credentialId: string; authenticatorData: string; signature: string; userHandle: string | null; credentialPublicKey: string },
    rpId: string,
    expectedCredentialId: Uint8Array,
    digest: Digest,
    clientDataJSON: string,
    verifyEs256: VerifyEs256
): Promise<AssertOutcome> {
    const authData = base64urlDecode(res.authenticatorData, ASSERTION_AUTH_DATA_LENGTH, ASSERTION_AUTH_DATA_LENGTH);
    if (!authData) return null;
    const ad = parseAuthenticatorData(authData);
    if (!ad || ad.attested !== null) return null;
    if (!flagsAreValid(ad, Op.Get) || ad.signCount !== 0) return null;
    if (!(await rpIdHashMatches(ad, rpId, digest))) return null;
    const credentialId = base64urlDecode(res.credentialId, 1, CREDENTIAL_ID_MAX);
    if (!credentialId || !bytesEqual(credentialId, expectedCredentialId)) return null;
    const signature = base64urlDecode(res.signature, SIGNATURE_MIN, SIGNATURE_MAX);
    if (!signature || !isDerEcdsaSignature(signature)) return null;
    // KeePassRPC's JSON serialiser leaves null members out, so an absent userHandle means null.
    const sent = res.userHandle ?? null;
    const userHandle = sent === null ? null : validUserHandle(sent);
    if (sent !== null && userHandle === null) return null;
    // Option B: the signature itself. Every failure from here on is SIGNATURE_INVALID.
    if (!(await signatureVerifies(res.credentialPublicKey, signature, authData, clientDataJSON, digest, verifyEs256))) {
        return SIGNATURE_INVALID;
    }
    return { authenticatorData: res.authenticatorData, signature: res.signature, userHandle };
}

// The canonical COSE_Key, as the SPKI WebCrypto imports. Re-encoding must reproduce the bytes exactly,
// so a non-canonical spelling of the same key is refused too.
function canonicalSpki(cose: Uint8Array): Uint8Array | null {
    const key = parseEs256CoseKey(cose);
    if (!key) return null;
    const canonical = encodeEs256CoseKey(key.x, key.y);
    if (!canonical || !bytesEqual(canonical, cose)) return null;
    return spkiFromCose(cose);
}

// Steps 1-4 of the Option B contract. Never throws: the injected verifier's exceptions count as false.
async function signatureVerifies(
    coseText: unknown,
    derSignature: Uint8Array,
    authData: Uint8Array,
    clientDataJSON: string,
    digest: Digest,
    verifyEs256: VerifyEs256
): Promise<boolean> {
    try {
        if (typeof clientDataJSON !== "string") return false;
        const cose = base64urlDecode(coseText, COSE_KEY_LENGTH, COSE_KEY_LENGTH);
        if (!cose) return false;
        const spki = canonicalSpki(cose);
        const raw = derEcdsaToRaw(derSignature);
        if (!spki || !raw) return false;
        const clientDataHash = await digest(new TextEncoder().encode(clientDataJSON));
        const signed = concatBytes([authData, clientDataHash]);
        return (await verifyEs256(spki, raw, signed)) === true;
    } catch {
        return false;
    }
}

function validUserHandle(text: string): string | null {
    return base64urlDecode(text, 1, USER_HANDLE_MAX) ? text : null;
}
