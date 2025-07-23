// clientDataJSON for WebAuthn create and get (section 8.5 of the plan). Pure.
//
// The background builds this string from the captured request context. It is returned only for
// inputs that match the canonical grammar exactly, so the server can rebuild it byte for byte.
// The result is null for anything else, and the key order is fixed: type, challenge, origin,
// crossOrigin (always false in v1, because only same-origin top-level requests are handled).

import { CHALLENGE_MAX_BYTES, ORIGIN_MAX_LENGTH } from "./constants";
import { base64urlDecode } from "./base64url";

const ORIGIN_CHARS = /^https?:\/\/[a-z0-9.:[\]-]+$/;

function isCanonicalOrigin(origin: string): boolean {
    if (origin.length > ORIGIN_MAX_LENGTH || !ORIGIN_CHARS.test(origin)) return false;
    try {
        return new URL(origin).origin === origin;
    } catch {
        return false;
    }
}

export function buildClientDataJSON(op: "create" | "get", challengeB64u: string, origin: string): string | null {
    if (op !== "create" && op !== "get") return null;
    if (base64urlDecode(challengeB64u, 1, CHALLENGE_MAX_BYTES) === null) return null;
    if (typeof origin !== "string" || !isCanonicalOrigin(origin)) return null;
    const type = op === "create" ? "webauthn.create" : "webauthn.get";
    return JSON.stringify({ type, challenge: challengeB64u, origin, crossOrigin: false });
}
