// The real ES256 verifier for the signature check in serverResultVerification (Option B). Uses
// WebCrypto only. Never throws: any failure, including an invalid point, is a plain `false`.

import type { VerifyEs256 } from "./serverResultVerification";

export const verifyEs256WithWebCrypto: VerifyEs256 = async (spki, rawSignature, data) => {
    try {
        const key = await crypto.subtle.importKey("spki", spki.slice(), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        return (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, rawSignature.slice(), data.slice())) === true;
    } catch {
        return false;
    }
};
