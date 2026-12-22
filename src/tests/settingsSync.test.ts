// Addon settings sync sources. Settings may come from the Kee Vault event session or, for Kee Vault 2
// desktop, from a WebSocket session that advertises BROWSER_SETTINGS_SYNC. Only one source is used
// at a time (the event session wins), KeePassRPC never receives any settings calls, and the
// ConfigSyncManager forgets its cached state when the source changes or closes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionType } from "../common/SessionType";
import { FeatureFlags } from "../common/FeatureFlags";

// What KeePassRPC advertises: DTO v2 but no settings sync
const KPRPC_FEATURES = [
    "KPRPC_FEATURE_VERSION_1_6",
    "KPRPC_GENERAL_CLIENTS",
    "KPRPC_SECURITY_FIX_20200729",
    "KPRPC_FEATURE_DTO_V2",
    "KPRPC_FEATURE_DTO_V2_R2",
    "KPRPC_FEATURE_ICON_REFERENCES"
];
// Kee Vault 2 desktop (WebSocket) and Kee Vault 2 web (event) both advertise the flag
const KV2_FEATURES = [...KPRPC_FEATURES, "BROWSER_SETTINGS_SYNC"];

const REMOTE_CONFIG = { settings: { logLevel: 3 }, version: 8 };
const EVENT_CONFIG = { settings: { logLevel: 4 }, version: 8 };
// The sorted file names of the databases each session reports
const EVENT_VAULT_ID = JSON.stringify(["event.kdbx"]);
const WS_VAULT_ID = JSON.stringify(["ws.kdbx"]);

const updateKeePassDatabases = vi.fn();
const updateFromRemoteConfig = vi.fn();

function fakeDb(fileName: string) {
    return {
        database: {
            name: fileName,
            fileName,
            icon: null,
            active: true,
            root: {
                title: fileName,
                uniqueID: "cm9vdA==",
                icon: { index: "49" },
                path: fileName,
                childLightEntries: [],
                childGroups: []
            }
        },
        icons: { databaseIcon: null, custom: [], standard: [] }
    };
}

interface FakeManagerOptions {
    active?: boolean;
    features?: string[];
}

// jsonrpcClient uses instanceof to tell the session types apart, so the fakes must have the
// right prototype. The real constructors are not run.
async function fakeManager(type: SessionType, options: FakeManagerOptions = {}) {
    const { EventSessionManager } = await import("../background/EventSession");
    const { WebsocketSessionManager } = await import("../background/WebsocketSession");
    const proto = type === SessionType.Event ? EventSessionManager.prototype : WebsocketSessionManager.prototype;
    const sm: any = Object.create(proto);
    sm.isActive = () => options.active ?? true;
    sm.features = () => (options.active === false ? [] : options.features ?? []);
    sm.isDtoV2Mode = () => FeatureFlags.serverSupportsDtoV2(sm.features());
    sm.sessionType = type;
    return sm;
}

interface Scenario {
    event?: FakeManagerOptions;
    websocket?: FakeManagerOptions;
    // Rejects GetAddonSettings when set
    settingsError?: Error;
    // Result of GetAddonSettings (default REMOTE_CONFIG, null when the server has none)
    settingsResult?: any;
    // The whole reply (resultWrapper) of a session to the database list request, instead of its default
    databaseReply?: { event?: any; websocket?: any };
}

async function setup(scenario: Scenario) {
    vi.resetModules();
    updateKeePassDatabases.mockClear();
    updateFromRemoteConfig.mockClear();
    vi.doMock("../background/KF", () => ({ kee: { updateKeePassDatabases } }));
    vi.doMock("../background/ConfigSyncManager", () => ({ configSyncManager: { updateFromRemoteConfig } }));
    const { jsonrpcClient } = await import("../background/jsonrpcClient");

    const smEvent = scenario.event ? await fakeManager(SessionType.Event, scenario.event) : await fakeManager(SessionType.Event, { active: false });
    const smWs = scenario.websocket ? await fakeManager(SessionType.Websocket, scenario.websocket) : await fakeManager(SessionType.Websocket, { active: false });
    const active = [smEvent, smWs].filter(sm => sm.isActive());

    const request = vi.fn(async (managers: any[], method: string) => {
        if (method === "GetAddonSettings") {
            if (scenario.settingsError) throw scenario.settingsError;
            return [{ sessionType: SessionType.Websocket, features: smWs.features(), resultWrapper: { result: "settingsResult" in scenario ? scenario.settingsResult : REMOTE_CONFIG } }];
        }
        if (method === "UpdateAddonSettings") return [];
        // GetAllDatabases / AllDatabasesAndIcons: one response per requested manager
        return managers.map(sm => ({
            sessionType: sm.sessionType,
            features: sm.features(),
            resultWrapper: scenario.databaseReply?.[sm.sessionType] ?? {
                result: sm.sessionType === SessionType.Event ? { dbs: [fakeDb("event.kdbx")], config: EVENT_CONFIG } : [fakeDb("ws.kdbx")]
            }
        }));
    });

    const client: any = Object.create(jsonrpcClient.prototype);
    client.iconCache = new (await import("../background/IconCache")).IconCache();
    client.kprpcClient = {
        getManagersForActiveSessions: () => active,
        getSessionManagerByType: (t: SessionType) => (t === SessionType.Event ? smEvent : smWs),
        request
    };
    return { client, request, smEvent, smWs };
}

function methodsCalled(request: ReturnType<typeof vi.fn>) {
    return request.mock.calls.map(c => c[1]);
}

describe("FeatureFlags.serverSupportsSettingsSync", () => {
    it("is true when BROWSER_SETTINGS_SYNC is advertised", () => {
        expect(FeatureFlags.serverSupportsSettingsSync(KV2_FEATURES)).toBe(true);
    });

    it("is false for KeePassRPC-like features", () => {
        expect(FeatureFlags.serverSupportsSettingsSync(KPRPC_FEATURES)).toBe(false);
    });

    it("is false for an empty feature list", () => {
        expect(FeatureFlags.serverSupportsSettingsSync([])).toBe(false);
    });
});

describe("WebSocket server without BROWSER_SETTINGS_SYNC (KeePassRPC)", () => {
    beforeEach(() => vi.clearAllMocks());

    it("settingsSyncSession is null", async () => {
        const { client } = await setup({ websocket: { features: KPRPC_FEATURES } });
        expect(client.settingsSyncSession()).toBeNull();
    });

    it("getAllDatabases does not request GetAddonSettings and does not sync config", async () => {
        const { client, request } = await setup({ websocket: { features: KPRPC_FEATURES } });
        await client.getAllDatabases();
        expect(methodsCalled(request)).toEqual(["AllDatabasesAndIcons"]);
        expect(updateKeePassDatabases).toHaveBeenCalledTimes(1);
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });

    it("updateAddonSettings sends nothing", async () => {
        const { client, request } = await setup({ websocket: { features: KPRPC_FEATURES } });
        client.updateAddonSettings({ logLevel: 2 }, 8);
        expect(request).not.toHaveBeenCalled();
    });
});

describe("WebSocket server with BROWSER_SETTINGS_SYNC (Kee Vault 2 desktop)", () => {
    beforeEach(() => vi.clearAllMocks());

    it("settingsSyncSession is the WebSocket manager", async () => {
        const { client, smWs } = await setup({ websocket: { features: KV2_FEATURES } });
        expect(client.settingsSyncSession()).toBe(smWs);
    });

    it("getAllDatabases requests GetAddonSettings (no params) from the WebSocket manager after refreshing the databases", async () => {
        const { client, request, smWs } = await setup({ websocket: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(methodsCalled(request)).toEqual(["AllDatabasesAndIcons", "GetAddonSettings"]);
        expect(request).toHaveBeenLastCalledWith([smWs], "GetAddonSettings", []);
        // Databases are published before the settings are requested
        expect(updateKeePassDatabases.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[1]);
    });

    it("passes the GetAddonSettings result to the sync manager with SessionType.Websocket", async () => {
        const { client } = await setup({ websocket: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledTimes(1);
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(REMOTE_CONFIG, SessionType.Websocket, WS_VAULT_ID);
    });

    it("does not call the sync manager when the server has no settings stored (null result)", async () => {
        const { client } = await setup({ websocket: { features: KV2_FEATURES }, settingsResult: null });
        await client.getAllDatabases();
        expect(updateKeePassDatabases).toHaveBeenCalledTimes(1);
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });

    it("does not throw when GetAddonSettings rejects, and the databases are still updated", async () => {
        const { client, request } = await setup({ websocket: { features: KV2_FEATURES }, settingsError: new Error("boom") });
        await expect(client.getAllDatabases()).resolves.toBeUndefined();
        expect(methodsCalled(request)).toContain("GetAddonSettings");
        expect(updateKeePassDatabases).toHaveBeenCalledTimes(1);
        expect(updateKeePassDatabases.mock.calls[0][0].map((d: any) => d.fileName)).toEqual(["ws.kdbx"]);
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });

    it("updateAddonSettings sends UpdateAddonSettings to the WebSocket manager", async () => {
        const { client, request, smWs } = await setup({ websocket: { features: KV2_FEATURES } });
        client.updateAddonSettings({ logLevel: 2 }, 8);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith([smWs], "UpdateAddonSettings", [{ logLevel: 2 }, 8]);
    });
});

describe("event and flagged WebSocket sessions both active", () => {
    beforeEach(() => vi.clearAllMocks());

    it("settingsSyncSession is the event manager", async () => {
        const { client, smEvent } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KV2_FEATURES } });
        expect(client.settingsSyncSession()).toBe(smEvent);
    });

    it("getAllDatabases never requests GetAddonSettings and applies the event config with SessionType.Event", async () => {
        const { client, request } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(methodsCalled(request)).not.toContain("GetAddonSettings");
        expect(updateFromRemoteConfig).toHaveBeenCalledTimes(1);
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(EVENT_CONFIG, SessionType.Event, EVENT_VAULT_ID);
        expect(updateKeePassDatabases.mock.calls[0][0].map((d: any) => d.fileName).sort()).toEqual(["event.kdbx", "ws.kdbx"]);
    });

    it("updateAddonSettings goes only to the event manager", async () => {
        const { client, request, smEvent } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KV2_FEATURES } });
        client.updateAddonSettings({ logLevel: 2 }, 8);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith([smEvent], "UpdateAddonSettings", [{ logLevel: 2 }, 8]);
    });

    it("the event session is used even when the WebSocket server has no settings sync flag", async () => {
        const { client, request, smEvent } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KPRPC_FEATURES } });
        expect(client.settingsSyncSession()).toBe(smEvent);
        await client.getAllDatabases();
        expect(methodsCalled(request)).not.toContain("GetAddonSettings");
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(EVENT_CONFIG, SessionType.Event, EVENT_VAULT_ID);
    });
});

describe("event session only (Kee Vault web)", () => {
    beforeEach(() => vi.clearAllMocks());

    it("applies the bundled config with SessionType.Event and sends updates to the event manager", async () => {
        const { client, request, smEvent } = await setup({ event: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(EVENT_CONFIG, SessionType.Event, EVENT_VAULT_ID);
        expect(methodsCalled(request)).not.toContain("GetAddonSettings");
        client.updateAddonSettings({ logLevel: 2 }, 8);
        expect(request).toHaveBeenLastCalledWith([smEvent], "UpdateAddonSettings", [{ logLevel: 2 }, 8]);
    });
});

describe("no sessions active", () => {
    it("settingsSyncSession is null and updateAddonSettings sends nothing", async () => {
        const { client, request } = await setup({});
        expect(client.settingsSyncSession()).toBeNull();
        client.updateAddonSettings({ logLevel: 2 }, 8);
        expect(request).not.toHaveBeenCalled();
    });

    it("a flagged but inactive WebSocket manager is not a sync session", async () => {
        const { client } = await setup({ websocket: { active: false, features: KV2_FEATURES } });
        expect(client.settingsSyncSession()).toBeNull();
    });
});

describe("ConfigSyncManager source tracking", () => {
    const setASAP = vi.fn();
    const migrate = vi.fn();

    async function load() {
        vi.resetModules();
        // doMock registrations outlive resetModules, so drop the jsonrpcClient scenarios' fake
        vi.doUnmock("../background/ConfigSyncManager");
        setASAP.mockClear();
        migrate.mockClear();
        vi.doMock("../background/KF", () => ({ kee: { KeePassRPC: { updateAddonSettings: vi.fn() } } }));
        vi.doMock("../common/ConfigManager", () => ({
            configManager: { current: { version: 8 }, setASAP, migrateFromRemoteToLatestVersion: migrate }
        }));
        const { configSyncManager } = await import("../background/ConfigSyncManager");
        return configSyncManager as any;
    }

    it("starts with no source", async () => {
        const csm = await load();
        expect(csm.currentSource()).toBeNull();
    });

    it("records the source and enables sync on a valid config", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Websocket, WS_VAULT_ID);
        expect(csm.currentSource()).toBe(SessionType.Websocket);
        expect(csm.enabled).toBe(true);
        expect(csm.lastKnownSynced).toEqual(REMOTE_CONFIG);
        expect(setASAP).toHaveBeenCalledWith(REMOTE_CONFIG.settings);
    });

    it("keeps its state when the same source reports again", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        csm.updateFromRemoteConfig({ settings: {}, version: -1 }, SessionType.Event);
        expect(csm.enabled).toBe(true);
        expect(csm.lastKnownSynced).toEqual(REMOTE_CONFIG);
    });

    it("resets lastKnownSynced and enabled when the source changes", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        expect(csm.enabled).toBe(true);

        // The new source has nothing usable, so nothing of the old source may survive
        csm.updateFromRemoteConfig(null, SessionType.Websocket);
        expect(csm.currentSource()).toBe(SessionType.Websocket);
        expect(csm.enabled).toBe(false);
        expect(csm.lastKnownSynced).toBeNull();
    });

    it("does not carry the old source's lastKnownSynced into the new source's first sync", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        csm.updateFromRemoteConfig({ settings: {}, version: -1 }, SessionType.Websocket);
        expect(csm.enabled).toBe(true);
        expect(csm.lastKnownSynced).toBeNull();
    });

    it("resetIfSource resets only for the matching source", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);

        csm.resetIfSource(SessionType.Websocket);
        expect(csm.currentSource()).toBe(SessionType.Event);
        expect(csm.enabled).toBe(true);
        expect(csm.lastKnownSynced).toEqual(REMOTE_CONFIG);

        csm.resetIfSource(SessionType.Event);
        expect(csm.currentSource()).toBeNull();
        expect(csm.enabled).toBe(false);
        expect(csm.lastKnownSynced).toBeNull();
    });

    it("resetIfSource does nothing when there is no source", async () => {
        const csm = await load();
        csm.resetIfSource(SessionType.Event);
        expect(csm.currentSource()).toBeNull();
        expect(csm.enabled).toBe(false);
    });

    it("reset clears the source", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Websocket);
        csm.reset();
        expect(csm.currentSource()).toBeNull();
        expect(csm.enabled).toBe(false);
    });
});

describe("closing sessions (kprpcClient)", () => {
    // Loads the real kprpcClient and ConfigSyncManager (sharing one module registry) with only the
    // Kee singleton, account manager and config manager replaced.
    async function load() {
        vi.resetModules();
        vi.doUnmock("../background/ConfigSyncManager");
        const kee = { _pauseKee: vi.fn(), _refreshKPDB: vi.fn(), inviteKeeVaultConnection: vi.fn(), updateKeePassDatabases, KeePassRPC: { updateAddonSettings: vi.fn() } };
        vi.doMock("../background/KF", () => ({ kee }));
        vi.doMock("../background/AccountManager", () => ({ accountManager: {} }));
        vi.doMock("../common/ConfigManager", () => ({
            configManager: { current: { version: 8 }, setASAP: vi.fn(), migrateFromRemoteToLatestVersion: vi.fn() }
        }));
        const { kprpcClient } = await import("../background/kprpcClient");
        const { configSyncManager } = await import("../background/ConfigSyncManager");
        return { proto: kprpcClient.prototype as any, csm: configSyncManager as any, kee };
    }

    function fakeClient(websocketActive: boolean, eventActive: boolean) {
        return {
            websocketSessionManager: { isActive: () => websocketActive },
            eventSessionManager: { isActive: () => eventActive },
            srpClientInternals: {},
            secretKey: "k"
        };
    }

    it("closing the event session resets an Event source and refreshes when the WebSocket session remains", async () => {
        const { proto, csm, kee } = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        proto.onEventSessionClosed.call(fakeClient(true, false));
        expect(csm.currentSource()).toBeNull();
        expect(csm.enabled).toBe(false);
        expect(csm.lastKnownSynced).toBeNull();
        expect(kee._refreshKPDB).toHaveBeenCalledTimes(1);
        expect(kee._pauseKee).not.toHaveBeenCalled();
    });

    it("closing the event session leaves a Websocket source alone", async () => {
        const { proto, csm } = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Websocket);
        proto.onEventSessionClosed.call(fakeClient(true, false));
        expect(csm.currentSource()).toBe(SessionType.Websocket);
        expect(csm.enabled).toBe(true);
        expect(csm.lastKnownSynced).toEqual(REMOTE_CONFIG);
    });

    it("closing the event session with no WebSocket session pauses Kee and still resets an Event source", async () => {
        const { proto, csm, kee } = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        proto.onEventSessionClosed.call(fakeClient(false, false));
        expect(csm.currentSource()).toBeNull();
        expect(kee._pauseKee).toHaveBeenCalledTimes(1);
    });

    it("closing the WebSocket session resets a Websocket source but not an Event source", async () => {
        const { proto, csm, kee } = await load();
        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Event);
        proto.onWebsocketSessionClosed.call(fakeClient(false, true));
        expect(csm.currentSource()).toBe(SessionType.Event);
        expect(csm.enabled).toBe(true);
        expect(kee._refreshKPDB).toHaveBeenCalledTimes(1);

        csm.updateFromRemoteConfig(REMOTE_CONFIG, SessionType.Websocket);
        proto.onWebsocketSessionClosed.call(fakeClient(false, true));
        expect(csm.currentSource()).toBeNull();
        expect(csm.enabled).toBe(false);
    });

    it("after the event session closes, settingsSyncSession returns the flagged WebSocket manager", async () => {
        // Same fakes the jsonrpcClient scenarios use: while the event manager is active it wins,
        // once it is inactive (closed) the WebSocket manager takes over.
        const { client, smEvent, smWs } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KV2_FEATURES } });
        expect(client.settingsSyncSession()).toBe(smEvent);
        let eventActive = true;
        smEvent.isActive = () => eventActive;
        eventActive = false;
        expect(client.settingsSyncSession()).toBe(smWs);
    });
});

describe("the order of a refresh (send only with a database open)", () => {
    beforeEach(() => vi.clearAllMocks());

    it("the event config reaches the sync manager before the database list is published", async () => {
        const { client } = await setup({ event: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig.mock.invocationCallOrder[0]).toBeLessThan(updateKeePassDatabases.mock.invocationCallOrder[0]);
    });

    it("work queued by the sync manager while it reads the event config runs after the database list is published", async () => {
        let queuedRanAfterPublish: boolean | undefined;
        updateFromRemoteConfig.mockImplementationOnce(() => {
            void Promise.resolve().then(() => {
                queuedRanAfterPublish = updateKeePassDatabases.mock.calls.length === 1;
            });
        });
        const { client } = await setup({ event: { features: KV2_FEATURES } });
        await client.getAllDatabases();
        expect(queuedRanAfterPublish).toBe(true);
    });

    it("a locked vault that reports no database gives no vault id", async () => {
        const { client } = await setup({
            event: { features: KV2_FEATURES },
            databaseReply: { event: { result: { dbs: [], config: { settings: {}, version: -1 } } } }
        });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledWith({ settings: {}, version: -1 }, SessionType.Event, null);
    });

    it("a locked Kee Vault 2 that leaves out the config passes undefined", async () => {
        const { client } = await setup({ event: { features: KV2_FEATURES }, databaseReply: { event: { result: { dbs: [] } } } });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(undefined, SessionType.Event, null);
    });

    it("the vault id is the sorted file names of the databases the sync session reported", async () => {
        const { client } = await setup({
            event: { features: KV2_FEATURES },
            databaseReply: { event: { result: { dbs: [fakeDb("b.kdbx"), fakeDb("a.kdbx")], config: EVENT_CONFIG } } }
        });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(EVENT_CONFIG, SessionType.Event, JSON.stringify(["a.kdbx", "b.kdbx"]));
    });
});

describe("error replies give no data (A3)", () => {
    beforeEach(() => vi.clearAllMocks());

    const ERROR_REPLY = { error: { message: "No database is open." } };

    it("an error reply to the database list adds no databases and does not stop the others", async () => {
        const { client } = await setup({
            event: { features: KV2_FEATURES },
            websocket: { features: KPRPC_FEATURES },
            databaseReply: { event: ERROR_REPLY }
        });
        await expect(client.getAllDatabases()).resolves.toBeUndefined();
        expect(updateKeePassDatabases).toHaveBeenCalledTimes(1);
        expect(updateKeePassDatabases.mock.calls[0][0].map((d: any) => d.fileName)).toEqual(["ws.kdbx"]);
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });

    it("an error reply that also carries a result is still an error", async () => {
        const { client } = await setup({
            websocket: { features: KPRPC_FEATURES },
            databaseReply: { websocket: { ...ERROR_REPLY, result: [fakeDb("ws.kdbx")] } }
        });
        await client.getAllDatabases();
        expect(updateKeePassDatabases).toHaveBeenCalledWith([]);
    });

    it("an event reply without a database list adds no databases", async () => {
        const { client } = await setup({ event: { features: KV2_FEATURES }, databaseReply: { event: { result: { config: EVENT_CONFIG } } } });
        await client.getAllDatabases();
        expect(updateKeePassDatabases).toHaveBeenCalledWith([]);
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(EVENT_CONFIG, SessionType.Event, null);
    });

    it("an error reply to GetAddonSettings is not passed to the sync manager", async () => {
        const { client, request } = await setup({ websocket: { features: KV2_FEATURES } });
        request.mockImplementationOnce(async (managers: any[]) =>
            managers.map(sm => ({ sessionType: sm.sessionType, features: sm.features(), resultWrapper: { result: [fakeDb("ws.kdbx")] } }))
        );
        request.mockImplementationOnce(async () => [{ sessionType: SessionType.Websocket, features: KV2_FEATURES, resultWrapper: ERROR_REPLY }]);
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });

    it("an error reply to GetPasswordProfiles gives no profiles from that session", async () => {
        const { client, request } = await setup({ event: { features: KV2_FEATURES }, websocket: { features: KPRPC_FEATURES } });
        request.mockImplementationOnce(async () => [
            { sessionType: SessionType.Event, features: KV2_FEATURES, resultWrapper: ERROR_REPLY },
            { sessionType: SessionType.Websocket, features: KPRPC_FEATURES, resultWrapper: { result: ["High"] } }
        ]);
        await expect(client.getPasswordProfiles()).resolves.toEqual([{ name: "High", sessionType: SessionType.Websocket }]);
    });

    it("an error reply to GeneratePassword gives no password", async () => {
        const { client, request, smWs } = await setup({ websocket: { features: KPRPC_FEATURES } });
        client.sessionManagerForPasswordProfile = () => smWs;
        request.mockImplementationOnce(async () => [{ sessionType: SessionType.Websocket, features: KPRPC_FEATURES, resultWrapper: ERROR_REPLY }]);
        await expect(client.generatePassword("High", "https://example.com/")).resolves.toBeUndefined();
    });

    it("updateAddonSettings resolves with the reply", async () => {
        const { client, request } = await setup({ event: { features: KV2_FEATURES } });
        request.mockImplementationOnce(async () => [{ sessionType: SessionType.Event, features: KV2_FEATURES, resultWrapper: ERROR_REPLY }]);
        await expect(client.updateAddonSettings({ logLevel: 2 }, 8)).resolves.toEqual([
            { sessionType: SessionType.Event, features: KV2_FEATURES, resultWrapper: ERROR_REPLY }
        ]);
    });
});
