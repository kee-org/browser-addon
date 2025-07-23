// Which servers kprpcClient admits. During the Kee Vault 2 rollout, Kee Vault (event session)
// servers do not need KPRPC_FEATURE_DTO_V2_R2, so Kee Vault 1 still connects (in DTO v1 mode).
// KeePassRPC (websocket) servers still do.
import { describe, expect, it, vi } from "vitest";

vi.mock("../background/KF", () => ({ kee: {} }));
vi.mock("../background/AccountManager", () => ({ accountManager: { featureEnabledMultiSessionTypes: false } }));

const { kprpcClient } = await import("../background/kprpcClient");
const { FeatureFlags } = await import("../common/FeatureFlags");

// What Kee Vault 1 advertises: the base features plus DTO_V2 but not its R2 revision
const KV1_FEATURES = [
    "KPRPC_FEATURE_VERSION_1_6",
    "KPRPC_GENERAL_CLIENTS",
    "KPRPC_SECURITY_FIX_20200729",
    "KPRPC_FEATURE_BROWSER_HOSTED",
    "KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING",
    "BROWSER_SETTINGS_SYNC",
    "KPRPC_FEATURE_DTO_V2"
];
const KV2_FEATURES = [...KV1_FEATURES, "KPRPC_FEATURE_DTO_V2_R2"];

const proto = kprpcClient.prototype as any;

function fakeClient() {
    return {
        serverHasRequiredFeatures: proto.serverHasRequiredFeatures,
        websocketSessionManager: { isActive: () => false },
        eventSessionManager: { closeSession: vi.fn() },
        store: { updateLatestConnectionError: vi.fn() },
        showConnectionMessage: vi.fn(),
        onConnectStartup: vi.fn()
    };
}

describe("event session feature gating", () => {
    it("admits Kee Vault 1 (no DTO_V2_R2)", () => {
        const client = fakeClient();
        proto.setupEventSession.call(client, KV1_FEATURES);
        expect(client.onConnectStartup).toHaveBeenCalledTimes(1);
        expect(client.eventSessionManager.closeSession).not.toHaveBeenCalled();
        expect(client.store.updateLatestConnectionError).not.toHaveBeenCalled();
    });

    it("admits Kee Vault 2", () => {
        const client = fakeClient();
        proto.setupEventSession.call(client, KV2_FEATURES);
        expect(client.onConnectStartup).toHaveBeenCalledTimes(1);
    });

    it("rejects a Kee Vault missing an always-required feature", () => {
        const client = fakeClient();
        proto.setupEventSession.call(
            client,
            KV1_FEATURES.filter(f => f !== "KPRPC_SECURITY_FIX_20200729")
        );
        expect(client.onConnectStartup).not.toHaveBeenCalled();
        expect(client.eventSessionManager.closeSession).toHaveBeenCalledTimes(1);
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("VERSION_CLIENT_TOO_HIGH");
    });

    it("chooses DTO v1 for Kee Vault 1 and v2 for Kee Vault 2", () => {
        expect(FeatureFlags.serverSupportsDtoV2(KV1_FEATURES)).toBe(false);
        expect(FeatureFlags.serverSupportsDtoV2(KV2_FEATURES)).toBe(true);
    });
});

describe("websocket (KeePassRPC) feature gating", () => {
    it("still rejects a server without DTO_V2_R2 (KeePassRPC 2.0.x)", () => {
        expect(proto.serverHasRequiredFeatures(KV1_FEATURES)).toBe(false);
    });

    it("admits a server with DTO_V2_R2", () => {
        expect(proto.serverHasRequiredFeatures(KV2_FEATURES)).toBe(true);
    });
});
