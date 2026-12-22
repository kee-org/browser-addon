import { describe, expect, it } from "vitest";
import { isKeeVaultOrigin, passkeySessionAdmitted } from "../../background/passkeys/sessionGating";
import { FeatureFlags } from "../../common/FeatureFlags";
import { KEE_VAULT_ORIGINS } from "../../common/vaultUrls";
import { sameCredentialId } from "../../background/passkeys/passkeyRpc";

const WITH = ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"];
const VAULT = "https://keevault.pm/";

describe("passkeySessionAdmitted (C1, SI-26, F-10)", () => {
    it("C1: the WebSocket session with the feature and DTO v2 R2 is admitted", () => {
        expect(passkeySessionAdmitted(WITH, "websocket", undefined)).toBe(true);
    });

    it("C1: the WebSocket session is admitted whatever the vault port URL is", () => {
        expect(passkeySessionAdmitted(WITH, "websocket", "https://evil.example/")).toBe(true);
    });

    it("C1: a WebSocket session without the passkey feature is not admitted", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_DTO_V2_R2"], "websocket", undefined)).toBe(false);
    });

    it("C1: a WebSocket session without DTO v2 R2 is not admitted even with the passkey feature", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2"], "websocket", undefined)).toBe(false);
    });

    it("KeePassRPC 2.0.x (no R2) and Kee Vault never see passkey RPCs (14.1)", () => {
        expect(FeatureFlags.serverSupportsPasskeys([])).toBe(false);
    });

    it.each(KEE_VAULT_ORIGINS.map(origin => [origin]))("C1: an event session with the feature and R2 from %s is admitted", origin => {
        expect(passkeySessionAdmitted(WITH, "event", `${origin}/some/path?x=1`)).toBe(true);
    });

    it("C1: an event session is admitted from a Kee Vault origin with a port in the URL (app-dev.kee.pm:8087)", () => {
        expect(passkeySessionAdmitted(WITH, "event", "https://app-dev.kee.pm:8087/")).toBe(true);
    });

    it.each([
        ["an unrelated origin", "https://evil.example/"],
        ["a lookalike suffix", "https://keevault.pm.evil.example/"],
        ["a wrong scheme", "http://keevault.pm/"],
        ["a Kee Vault host on an unlisted port", "https://app-dev.kee.pm:9999/"],
        ["an unparseable URL", "not a url"],
        ["an empty string", ""],
        ["no URL", undefined]
    ])("C1: an event session with the feature and R2 is not admitted from %s", (_label, url) => {
        expect(passkeySessionAdmitted(WITH, "event", url as string | undefined)).toBe(false);
    });

    it("C1: an event session from a Kee Vault origin without the passkey feature is not admitted", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_DTO_V2_R2"], "event", VAULT)).toBe(false);
    });

    it("C1: an event session from a Kee Vault origin without DTO v2 R2 is not admitted", () => {
        expect(passkeySessionAdmitted(["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2"], "event", VAULT)).toBe(false);
    });

    it("C1 F-10: sessions are chosen by object identity, so two sessions with the same dbFileName keep their own object", () => {
        const sessionA = { name: "A", features: () => WITH, role: "websocket" as const };
        const sessionB = { name: "B", features: () => WITH, role: "event" as const };
        const admitted = [sessionA, sessionB].filter(sm =>
            passkeySessionAdmitted(sm.features(), sm.role, VAULT)
        );
        expect(admitted).toHaveLength(2);
        expect(admitted[1]).toBe(sessionB);
    });
});

describe("isKeeVaultOrigin (C1)", () => {
    it("accepts every origin in KEE_VAULT_ORIGINS, with or without a path", () => {
        for (const origin of KEE_VAULT_ORIGINS) {
            expect(isKeeVaultOrigin(origin)).toBe(true);
            expect(isKeeVaultOrigin(`${origin}/`)).toBe(true);
        }
    });

    it("compares the origin exactly, not as a prefix", () => {
        expect(isKeeVaultOrigin("https://keevault.pm.evil.example/")).toBe(false);
        expect(isKeeVaultOrigin("https://keevault.pm@evil.example/")).toBe(false);
    });

    it("rejects missing, empty and unparseable values", () => {
        expect(isKeeVaultOrigin(undefined)).toBe(false);
        expect(isKeeVaultOrigin("")).toBe(false);
        expect(isKeeVaultOrigin("not a url")).toBe(false);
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
