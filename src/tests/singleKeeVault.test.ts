// Only one Kee Vault can be connected at a time: the web app (event session) or the desktop app
// (WebSocket session). The multi-session account feature only lets KeePass and the Kee Vault web
// app connect together, so these tests turn it on to show that it never admits two Kee Vaults.
import { describe, expect, it, vi } from "vitest";

vi.mock("../background/KF", () => ({ kee: { _pauseKee: vi.fn(), _refreshKPDB: vi.fn() } }));
vi.mock("../background/AccountManager", () => ({ accountManager: { featureEnabledMultiSessionTypes: true } }));

const { kprpcClient } = await import("../background/kprpcClient");
const { FeatureFlags } = await import("../common/FeatureFlags");

const BASE_FEATURES = [
    "KPRPC_FEATURE_VERSION_1_6",
    "KPRPC_GENERAL_CLIENTS",
    "KPRPC_SECURITY_FIX_20200729",
    "KPRPC_FEATURE_DTO_V2",
    "KPRPC_FEATURE_DTO_V2_R2"
];
const KEEPASS_FEATURES = [...BASE_FEATURES, "KPRPC_OPEN_AND_FOCUS_DATABASE"];
const KEE_VAULT_DESKTOP_FEATURES = [...BASE_FEATURES, "BROWSER_SETTINGS_SYNC", "KPRPC_OPEN_AND_FOCUS_DATABASE"];
const KEE_VAULT_WEB_FEATURES = [...BASE_FEATURES, "KPRPC_FEATURE_BROWSER_HOSTED", "BROWSER_SETTINGS_SYNC"];

const proto = kprpcClient.prototype as any;

function fakeClient(opts: { eventActive: boolean; websocketActive: boolean; websocketFeatures?: string[] }) {
    const client = Object.create(proto);
    client.eventSessionManager = { isActive: () => opts.eventActive, closeSession: vi.fn() };
    client.websocketSessionManager = {
        isActive: () => opts.websocketActive,
        features: () => (opts.websocketActive ? opts.websocketFeatures ?? [] : []),
        closeSession: vi.fn(),
        setClaimedFeatures: vi.fn(),
        connectionProhibitedUntil: new Date(0)
    };
    client.store = { updateLatestConnectionError: vi.fn() };
    client.showConnectionMessage = vi.fn();
    client.onConnectStartup = vi.fn();
    client.checkServerSecurityLevel = () => true;
    client.keyChallengeResponse1 = vi.fn();
    return client;
}

function keyChallengeSetup(features: string[]) {
    return { protocol: "setup", features, key: { sc: "challenge", securityLevel: 2 } };
}

describe("telling Kee Vault desktop apart from KeePass", () => {
    it("recognises the desktop app by its WebSocket features", () => {
        expect(FeatureFlags.websocketServerIsKeeVault(KEE_VAULT_DESKTOP_FEATURES)).toBe(true);
        expect(FeatureFlags.websocketServerIsKeeVault(KEEPASS_FEATURES)).toBe(false);
    });

    it("knows which servers can be focused", () => {
        expect(FeatureFlags.serverSupportsOpenAndFocusDatabase(KEE_VAULT_DESKTOP_FEATURES)).toBe(true);
        expect(FeatureFlags.serverSupportsOpenAndFocusDatabase(BASE_FEATURES)).toBe(false);
    });

    it("reports the active WebSocket server", () => {
        expect(fakeClient({ eventActive: false, websocketActive: true, websocketFeatures: KEE_VAULT_DESKTOP_FEATURES }).websocketServerIsKeeVault).toBe(true);
        expect(fakeClient({ eventActive: false, websocketActive: true, websocketFeatures: KEEPASS_FEATURES }).websocketServerIsKeeVault).toBe(false);
        expect(fakeClient({ eventActive: false, websocketActive: false, websocketFeatures: KEE_VAULT_DESKTOP_FEATURES }).websocketServerIsKeeVault).toBe(false);
    });
});

describe("desktop app connecting while the web app is connected", () => {
    it("is turned away during the handshake, before authentication, and waits before retrying", () => {
        const client = fakeClient({ eventActive: true, websocketActive: false });
        const before = Date.now();
        client.receiveSetup(keyChallengeSetup(KEE_VAULT_DESKTOP_FEATURES));
        expect(client.websocketSessionManager.closeSession).toHaveBeenCalledTimes(1);
        expect(client.websocketSessionManager.setClaimedFeatures).not.toHaveBeenCalled();
        expect(client.keyChallengeResponse1).not.toHaveBeenCalled();
        expect(client.websocketSessionManager.connectionProhibitedUntil.getTime()).toBeGreaterThanOrEqual(before + 30000);
    });

    it("lets KeePass connect alongside the web app (multi-session feature)", () => {
        const client = fakeClient({ eventActive: true, websocketActive: false });
        client.receiveSetup(keyChallengeSetup(KEEPASS_FEATURES));
        expect(client.websocketSessionManager.closeSession).not.toHaveBeenCalled();
        expect(client.websocketSessionManager.setClaimedFeatures).toHaveBeenCalledWith(KEEPASS_FEATURES);
        expect(client.keyChallengeResponse1).toHaveBeenCalledTimes(1);
    });

    it("connects when the web app is not connected", () => {
        const client = fakeClient({ eventActive: false, websocketActive: false });
        client.receiveSetup(keyChallengeSetup(KEE_VAULT_DESKTOP_FEATURES));
        expect(client.websocketSessionManager.closeSession).not.toHaveBeenCalled();
        expect(client.keyChallengeResponse1).toHaveBeenCalledTimes(1);
    });

    it("is turned away if the web app connected while it was authenticating", () => {
        const client = fakeClient({ eventActive: true, websocketActive: true, websocketFeatures: KEE_VAULT_DESKTOP_FEATURES });
        client.onWebsocketSessionAuthenticated();
        expect(client.websocketSessionManager.closeSession).toHaveBeenCalledTimes(1);
        expect(client.onConnectStartup).not.toHaveBeenCalled();
    });

    it("starts normally once authenticated when the web app is not connected", () => {
        const client = fakeClient({ eventActive: false, websocketActive: true, websocketFeatures: KEE_VAULT_DESKTOP_FEATURES });
        client.onWebsocketSessionAuthenticated();
        expect(client.websocketSessionManager.closeSession).not.toHaveBeenCalled();
        expect(client.onConnectStartup).toHaveBeenCalledTimes(1);
    });

    it("can retry as soon as the web app disconnects", () => {
        const client = fakeClient({ eventActive: true, websocketActive: false });
        client.receiveSetup(keyChallengeSetup(KEE_VAULT_DESKTOP_FEATURES));
        client.onEventSessionClosed();
        expect(client.websocketSessionManager.connectionProhibitedUntil.getTime()).toBe(0);
    });

    it("leaves other connection waits alone when the web app disconnects", () => {
        const client = fakeClient({ eventActive: false, websocketActive: false });
        const throttled = new Date(Date.now() + 60000);
        client.websocketSessionManager.connectionProhibitedUntil = throttled;
        client.onEventSessionClosed();
        expect(client.websocketSessionManager.connectionProhibitedUntil).toBe(throttled);
    });
});

describe("web app connecting while a desktop server is connected", () => {
    it("is turned away when the desktop server is Kee Vault", () => {
        const client = fakeClient({ eventActive: false, websocketActive: true, websocketFeatures: KEE_VAULT_DESKTOP_FEATURES });
        client.setupEventSession(KEE_VAULT_WEB_FEATURES);
        expect(client.eventSessionManager.closeSession).toHaveBeenCalledTimes(1);
        expect(client.onConnectStartup).not.toHaveBeenCalled();
    });

    it("connects alongside KeePass (multi-session feature)", () => {
        const client = fakeClient({ eventActive: false, websocketActive: true, websocketFeatures: KEEPASS_FEATURES });
        client.setupEventSession(KEE_VAULT_WEB_FEATURES);
        expect(client.eventSessionManager.closeSession).not.toHaveBeenCalled();
        expect(client.onConnectStartup).toHaveBeenCalledTimes(1);
    });
});
