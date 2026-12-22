import { describe, expect, it } from "vitest";
import { isRejectCode, passkeyErrorCodeOf, PasskeyErrorCode, RejectCode } from "../../passkeys/errors";

describe("passkeyErrorCodeOf", () => {
    it("maps every documented server code, with or without a detail suffix", () => {
        expect(passkeyErrorCodeOf("PASSKEY_RPID_INVALID")).toBe("PASSKEY_RPID_INVALID");
        expect(passkeyErrorCodeOf("PASSKEY_DB_LOCKED: database is closed")).toBe("PASSKEY_DB_LOCKED");
        expect(passkeyErrorCodeOf("PASSKEY_STORAGE_FAILED some text")).toBe("PASSKEY_STORAGE_FAILED");
    });

    it("returns null for unknown or non-PASSKEY messages", () => {
        expect(passkeyErrorCodeOf("PASSKEY_MADE_UP")).toBeNull();
        expect(passkeyErrorCodeOf("Some other error")).toBeNull();
        expect(passkeyErrorCodeOf("passkey_rpid_invalid")).toBeNull();
        expect(passkeyErrorCodeOf("PASSKEY_")).toBeNull();
        expect(passkeyErrorCodeOf("")).toBeNull();
    });

    it("is total for hostile values", () => {
        const hostile: unknown[] = [undefined, null, 1, {}, [], Symbol("s"), { toString: () => "PASSKEY_INTERNAL" }];
        for (const value of hostile) expect(passkeyErrorCodeOf(value)).toBeNull();
        const throwing = { get length() { throw new Error("boom"); } };
        expect(passkeyErrorCodeOf(throwing)).toBeNull();
    });

    it("bounds the work on very long messages", () => {
        expect(passkeyErrorCodeOf("PASSKEY_" + "A".repeat(1_000_000))).toBeNull();
    });
});

describe("Option B: PasskeyErrorCode.SignatureInvalid", () => {
    it("Option B: is the extension-local code PASSKEY_SIGNATURE_INVALID", () => {
        expect(PasskeyErrorCode.SignatureInvalid).toBe("PASSKEY_SIGNATURE_INVALID");
    });

    it("Option B: a server message with that code is not accepted, so it maps to null (and so to PASSKEY_INTERNAL)", () => {
        expect(passkeyErrorCodeOf("PASSKEY_SIGNATURE_INVALID")).toBeNull();
        expect(passkeyErrorCodeOf("PASSKEY_SIGNATURE_INVALID: the signature did not verify")).toBeNull();
    });
});

describe("isRejectCode", () => {
    it("accepts exactly the four DOMException names the MAIN script may produce", () => {
        expect(isRejectCode("NotAllowedError")).toBe(true);
        expect(isRejectCode("InvalidStateError")).toBe(true);
        expect(isRejectCode("AbortError")).toBe(true);
        expect(isRejectCode("SecurityError")).toBe(true);
        expect(RejectCode.NotAllowed).toBe("NotAllowedError");
    });

    it("rejects other strings and non-strings", () => {
        expect(isRejectCode("TypeError")).toBe(false);
        expect(isRejectCode("notallowederror")).toBe(false);
        expect(isRejectCode(undefined)).toBe(false);
        expect(isRejectCode({ toString: () => "AbortError" })).toBe(false);
    });
});
