// Verifies the server's replies before anything is released to the page (PASSKEYS_PLAN 10.1, 10.2,
// SI-5, SI-19c, F-14, F-15, F-28). Pure apart from the injected SHA-256. A failing reply is refused
// as a whole: every function here returns null rather than a partly valid result.

import { base64urlDecode, base64urlEncode, bytesEqual } from "../../passkeys/base64url";
import { parseAttestationObject, parseAuthenticatorData, isDerEcdsaSignature, type ParsedAuthenticatorData } from "../../passkeys/authData";
import { spkiFromCose } from "../../passkeys/cose";
import { RESULT_BLOB_MAX_BYTES } from "../../passkeys/constants";
import { Op } from "../../passkeys/messages";

export type Digest = (data: Uint8Array) => Promise<Uint8Array>;

// Minimum and maximum credential id lengths the server may return (14.2 and 10.1).
const CREATE_CREDENTIAL_ID_MIN = 16;
const CREDENTIAL_ID_MAX = 1023;
const USER_HANDLE_MAX = 64;
const SIGNATURE_MIN = 8;
const SIGNATURE_MAX = 72;
const ASSERTION_AUTH_DATA_LENGTH = 37;
const ZERO_AAGUID = new Uint8Array(16);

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
export function flagsAreValid(ad: ParsedAuthenticatorData, op: Op): boolean {
    const f = ad.flags;
    if (!f.up || f.uv || f.rfu1 || f.rfu2 || f.ed) return false;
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
    digest: Digest
): Promise<VerifiedCreate | null> {
    const parsed = parseCreateAuthData(res.attestationObject);
    if (!parsed) return null;
    const { authData, ad } = parsed;
    if (!flagsAreValid(ad, Op.Create) || ad.signCount !== 0) return null;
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
export async function verifyAssertResult(
    res: { credentialId: string; authenticatorData: string; signature: string; userHandle: string | null },
    rpId: string,
    expectedCredentialId: Uint8Array,
    digest: Digest
): Promise<VerifiedAssertion | null> {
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
    const userHandle = res.userHandle === null ? null : validUserHandle(res.userHandle);
    if (res.userHandle !== null && userHandle === null) return null;
    return { authenticatorData: res.authenticatorData, signature: res.signature, userHandle };
}

function validUserHandle(text: string): string | null {
    return base64urlDecode(text, 1, USER_HANDLE_MAX) ? text : null;
}
