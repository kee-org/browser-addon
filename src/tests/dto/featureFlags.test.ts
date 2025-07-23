import { describe, expect, it } from "vitest";
import {
    FeatureFlags,
    KPRPC_FEATURE_ENTRY_EXPIRY_WRITE,
    KPRPC_FEATURE_PASSWORD_LEAK_STATUS,
    serverAdvertises
} from "../../common/FeatureFlags";

describe("FeatureFlags.serverSupportsDtoV2 (T1.1, D7)", () => {
    it("is false when the server advertises only KPRPC_FEATURE_DTO_V2", () => {
        expect(FeatureFlags.serverSupportsDtoV2(["KPRPC_FEATURE_DTO_V2"])).toBe(false);
    });

    it("is true when the server advertises KPRPC_FEATURE_DTO_V2_R2", () => {
        expect(
            FeatureFlags.serverSupportsDtoV2(["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"])
        ).toBe(true);
    });

    it("is false for an empty feature list", () => {
        expect(FeatureFlags.serverSupportsDtoV2([])).toBe(false);
    });
});

describe("FeatureFlags.offered icon references (T2.3)", () => {
    it("offers KPRPC_FEATURE_ICON_REFERENCES and KPRPC_FEATURE_ICON_SET_1 (the standard icons are bundled)", () => {
        expect(FeatureFlags.offered).toContain("KPRPC_FEATURE_ICON_REFERENCES");
        expect(FeatureFlags.offered).toContain("KPRPC_FEATURE_ICON_SET_1");
    });

    it("does not require the flag, so servers without it still connect", () => {
        expect(FeatureFlags.required).not.toContain("KPRPC_FEATURE_ICON_REFERENCES");
    });
});

describe("FeatureFlags.serverSupportsCustomPasswordProfile", () => {
    it("is true when the server advertises KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE", () => {
        expect(
            FeatureFlags.serverSupportsCustomPasswordProfile(["KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE"])
        ).toBe(true);
    });

    it("is false for a server without it, including one with every other feature", () => {
        expect(
            FeatureFlags.serverSupportsCustomPasswordProfile(["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"])
        ).toBe(false);
        expect(FeatureFlags.serverSupportsCustomPasswordProfile([])).toBe(false);
    });

    it("is not offered by the client, because only the server advertises it", () => {
        expect(FeatureFlags.offered).not.toContain("KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE");
    });
});

describe("FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse", () => {
    it("is true exactly when the server advertises DTO v2 R2 (no flag of its own)", () => {
        expect(
            FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse(["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"])
        ).toBe(true);
        expect(FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse(["KPRPC_FEATURE_DTO_V2"])).toBe(false);
        expect(FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse(["KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE"])).toBe(false);
        expect(FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse([])).toBe(false);
    });
});

describe("serverAdvertises (server-advertised flags)", () => {
    it("exports the names of the password-leak and expiry-write flags", () => {
        expect(KPRPC_FEATURE_PASSWORD_LEAK_STATUS).toBe("KPRPC_FEATURE_PASSWORD_LEAK_STATUS");
        expect(KPRPC_FEATURE_ENTRY_EXPIRY_WRITE).toBe("KPRPC_FEATURE_ENTRY_EXPIRY_WRITE");
    });

    it("is true only when the exact flag is in the server's list", () => {
        const features = ["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_PASSWORD_LEAK_STATUS"];
        expect(serverAdvertises(features, KPRPC_FEATURE_PASSWORD_LEAK_STATUS)).toBe(true);
        expect(serverAdvertises(features, KPRPC_FEATURE_ENTRY_EXPIRY_WRITE)).toBe(false);
    });

    it("is false for an empty list and does not match a prefix", () => {
        expect(serverAdvertises([], KPRPC_FEATURE_PASSWORD_LEAK_STATUS)).toBe(false);
        expect(serverAdvertises(["KPRPC_FEATURE_PASSWORD_LEAK"], KPRPC_FEATURE_PASSWORD_LEAK_STATUS)).toBe(false);
    });

    it("is not offered by the client, because only the server advertises them", () => {
        expect(FeatureFlags.offered).not.toContain(KPRPC_FEATURE_PASSWORD_LEAK_STATUS);
        expect(FeatureFlags.offered).not.toContain(KPRPC_FEATURE_ENTRY_EXPIRY_WRITE);
    });
});

describe("FeatureFlags.serverSupportsPasskeys (passkeys plan 14.1)", () => {
    it("is true only when the server advertises both the passkey flag and DTO v2 R2", () => {
        expect(FeatureFlags.serverSupportsPasskeys(["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"])).toBe(true);
    });

    it("is false without the passkey flag, even with DTO v2 R2", () => {
        expect(FeatureFlags.serverSupportsPasskeys(["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"])).toBe(false);
    });

    it("is false with the passkey flag but without DTO v2 R2 (KeePassRPC 2.0.0-2.0.2)", () => {
        expect(FeatureFlags.serverSupportsPasskeys(["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2"])).toBe(false);
    });

    it("is false for an empty feature list", () => {
        expect(FeatureFlags.serverSupportsPasskeys([])).toBe(false);
    });

    it("is offered by the client so the server knows it can be used", () => {
        expect(FeatureFlags.offered).toContain("KPRPC_FEATURE_PASSKEYS");
    });

    it("is not required, so servers without it still connect", () => {
        expect(FeatureFlags.required).not.toContain("KPRPC_FEATURE_PASSKEYS");
    });
});

describe("FeatureFlags.requiredEventSession (Kee Vault 1 transition)", () => {
    it("keeps DTO_V2_R2 required for KeePassRPC (websocket) servers", () => {
        expect(FeatureFlags.required).toContain("KPRPC_FEATURE_DTO_V2_R2");
    });

    it("does not require DTO_V2_R2 of Kee Vault, so Kee Vault 1 still connects", () => {
        expect(FeatureFlags.requiredEventSession).not.toContain("KPRPC_FEATURE_DTO_V2_R2");
    });

    it("requires everything else that `required` does", () => {
        expect(FeatureFlags.requiredEventSession).toEqual(
            FeatureFlags.required.filter(f => f !== "KPRPC_FEATURE_DTO_V2_R2")
        );
        expect(FeatureFlags.requiredEventSession.length).toBeGreaterThan(0);
    });
});
