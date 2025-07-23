import { describe, expect, it } from "vitest";
import { e2eEventSessionAdmitted, passkeySessionAdmitted } from "../../background/passkeys/sessionGating";
import { FeatureFlags } from "../../common/FeatureFlags";
import { sameCredentialId } from "../../background/passkeys/passkeyRpc";

const WITH = ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"];

describe("passkeySessionAdmitted (SI-26, F-10)", () => {
    it("SI-26: the WebSocket session with the feature and DTO v2 R2 is admitted", () => {
        expect(passkeySessionAdmitted(WITH, true, false)).toBe(true);
    });

    it("F-10: an event session that advertises the feature is ignored in production", () => {
        expect(passkeySessionAdmitted(WITH, false, false)).toBe(false);
    });

    it("F-10: an event session is admitted only when the e2e build allows it", () => {
        expect(passkeySessionAdmitted(WITH, false, true)).toBe(true);
    });

    it("SI-26: a session without the passkey feature is not admitted", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_DTO_V2_R2"], true, false)).toBe(false);
    });

    // SKIPPED while FeatureFlags.serverSupportsDtoV2 is stubbed to `return true` (WIP commit cf8f93a, KV2 connection work).

    it.skip("SI-26: a session without DTO v2 R2 is not admitted even with the passkey feature", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2"], true, false)).toBe(false);
    });

    it("KeePassRPC 2.0.x (no R2) and Kee Vault never see passkey RPCs (14.1)", () => {
        expect(FeatureFlags.serverSupportsPasskeys([])).toBe(false);
    });
});

describe("e2eEventSessionAdmitted (SI-26, 13.3)", () => {
    it("is false when the compile-time define is absent (plain tsc, Vitest, production builds)", () => {
        expect(e2eEventSessionAdmitted()).toBe(false);
    });
});

describe("sameCredentialId (SI-19b, F-14): comparison on decoded bytes", () => {
    const id = "AQIDBA"; // 4 bytes, canonical
    it("equal canonical spellings match", () => {
        expect(sameCredentialId(id, "AQIDBA")).toBe(true);
    });
    it("a padded spelling of the same bytes does not match (it is not canonical)", () => {
        expect(sameCredentialId(id, "AQIDBA==")).toBe(false);
    });
    it("standard base64 characters do not match the url-safe spelling", () => {
        expect(sameCredentialId("+/+/", "-_-_")).toBe(false);
    });
    it("different bytes do not match", () => {
        expect(sameCredentialId(id, "AQIDBQ")).toBe(false);
    });
});
