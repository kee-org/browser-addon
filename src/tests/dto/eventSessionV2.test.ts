import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionType } from "../../common/model/SessionType";
import allDatabasesAndIconsJson from "./fixtures/allDatabasesAndIcons-v2.json";

// Kee Vault 2 wraps the v2 database list for event sessions only: { dbs, config }.
// WebSocket sessions (KeePassRPC) return the bare array.

const updateKeePassDatabases = vi.fn();
const updateFromRemoteConfig = vi.fn();

async function setup(sessionType: SessionType, result: any) {
    vi.resetModules();
    updateKeePassDatabases.mockClear();
    updateFromRemoteConfig.mockClear();
    vi.doMock("../../background/KF", () => ({ kee: { updateKeePassDatabases } }));
    vi.doMock("../../background/ConfigSyncManager", () => ({
        configSyncManager: { updateFromRemoteConfig }
    }));
    const { jsonrpcClient } = await import("../../background/jsonrpcClient");
    // getAllDatabases picks the settings sync source with instanceof, so the fake has the real prototype
    const { EventSessionManager } = await import("../../background/EventSession");
    const { WebsocketSessionManager } = await import("../../background/WebsocketSession");
    const features = ["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_ICON_REFERENCES"];
    const sessionManager: any = Object.create(
        (sessionType === SessionType.Event ? EventSessionManager : WebsocketSessionManager).prototype
    );
    sessionManager.isDtoV2Mode = () => true;
    sessionManager.isActive = () => true;
    sessionManager.features = () => features;
    const client: any = Object.create(jsonrpcClient.prototype);
    client.iconCache = new (await import("../../background/IconCache")).IconCache();
    client.kprpcClient = {
        getManagersForActiveSessions: () => [sessionManager],
        getSessionManagerByType: (type: SessionType) => (type === sessionType ? sessionManager : null),
        request: async () => [
            { sessionType, features, resultWrapper: { result } }
        ]
    };
    return client;
}

describe("getAllDatabases v2 response shape by session type", () => {
    const dbs = allDatabasesAndIconsJson as any[];
    const config = { settings: { logLevel: 3 }, version: 8 };
    // The sorted file names of the databases the event session reported
    const vaultId = JSON.stringify(dbs.map(d => d.database.fileName).sort());

    beforeEach(() => vi.clearAllMocks());

    it("reads { dbs, config } from an event session and syncs the config", async () => {
        const client = await setup(SessionType.Event, { dbs, config });
        await client.getAllDatabases();
        expect(updateKeePassDatabases).toHaveBeenCalledTimes(1);
        expect(updateKeePassDatabases.mock.calls[0][0].length).toBe(dbs.length);
        expect(updateKeePassDatabases.mock.calls[0][0][0].icon.iconImageData).toBe("PERSONAL-DB-ICON");
        expect(updateFromRemoteConfig).toHaveBeenCalledWith(config, SessionType.Event, vaultId);
    });

    it("passes the default { settings: {}, version: -1 } config through to the sync manager", async () => {
        const client = await setup(SessionType.Event, { dbs, config: { settings: {}, version: -1 } });
        await client.getAllDatabases();
        expect(updateFromRemoteConfig).toHaveBeenCalledWith({ settings: {}, version: -1 }, SessionType.Event, vaultId);
    });

    it("reads a bare array from a WebSocket session and does not sync config", async () => {
        const client = await setup(SessionType.Websocket, dbs);
        await client.getAllDatabases();
        expect(updateKeePassDatabases.mock.calls[0][0].length).toBe(dbs.length);
        expect(updateFromRemoteConfig).not.toHaveBeenCalled();
    });
});
