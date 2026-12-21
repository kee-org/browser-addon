// A vault that has our settings must not be sent them again. Kee Vault 2 saves the vault for every
// UpdateAddonSettings and reports each save (signal 8). Kee then refreshes, saves its config and compares the settings
// again, so a comparison that can never succeed is an endless loop of vault saves and uploads.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionType } from "../common/SessionType";

const ROUNDS = 5;

describe("settings sync reaches a stable state", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        vi.doUnmock("../background/ConfigSyncManager");
        vi.doUnmock("../common/ConfigManager");
    });

    // stored: this browser's saved config, or undefined for a new profile.
    // vault: the vault's { settings, version }. Like Kee Vault 1 and 2, a write is merged into the stored settings.
    async function setup(stored: any, vault: any) {
        const sends: any[] = [];
        const updateAddonSettings = vi.fn((settings: any, version: number) => {
            const wire = JSON.parse(JSON.stringify({ settings, version }));
            sends.push(wire);
            vault = { settings: { ...vault.settings, ...wire.settings }, version };
        });
        vi.doMock("../background/KF", () => ({ kee: { KeePassRPC: { updateAddonSettings } } }));
        const text = stored === undefined ? undefined : JSON.stringify(stored);
        vi.spyOn(chrome.storage.local, "get").mockImplementation((async () =>
            text === undefined ? {} : { keeConfigPageCount: 1, keeConfigPage0: text }) as any);
        const { configManager } = await import("../common/ConfigManager");
        await configManager.load();
        const { configSyncManager } = await import("../background/ConfigSyncManager");

        // One database refresh: the vault's settings arrive and the config is saved, which runs the change listener
        const refresh = () => {
            configSyncManager.updateFromRemoteConfig(JSON.parse(JSON.stringify(vault)), SessionType.Event);
            configSyncManager.updateToRemoteConfig(configManager.current);
        };
        return { sends, refresh, configManager, configSyncManager, vault: () => vault };
    }

    async function savedConfig(changes: any = {}) {
        const { defaultConfig } = await import("../common/ConfigManager");
        const config = { ...JSON.parse(JSON.stringify(defaultConfig)), ...changes };
        vi.resetModules();
        return config;
    }

    const EMPTY_VAULT = { settings: {}, version: -1 };

    it("a new user, who has no mruGroup yet, sends the settings once", async () => {
        const { sends, refresh } = await setup(undefined, EMPTY_VAULT);
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(1);
    });

    it("a profile from before a synced setting existed sends the settings once", async () => {
        const stored = await savedConfig({ mruGroup: { a: "b" }, autoFillFieldsWithExistingValue: undefined });
        const { sends, refresh } = await setup(stored, EMPTY_VAULT);
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(1);
        expect(sends[0].settings.autoFillFieldsWithExistingValue).toBe(false);
    });

    it("a setting that only another add-on version knows does not cause sends", async () => {
        const first = await setup(undefined, EMPTY_VAULT);
        first.refresh();
        const vault = first.vault();
        vault.settings.settingFromTheFuture = true;
        vi.resetModules();
        const { sends, refresh } = await setup(undefined, vault);
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(0);
        expect(vault.settings.settingFromTheFuture).toBe(true);
    });

    it("a vault without one of our settings is sent them once", async () => {
        const first = await setup(undefined, EMPTY_VAULT);
        first.refresh();
        const vault = first.vault();
        delete vault.settings.saveFavicons;
        vi.resetModules();
        const { sends, refresh } = await setup(undefined, vault);
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(1);
        expect(sends[0].settings.saveFavicons).toBe(true);
    });

    it("a real change is still sent, once", async () => {
        const { sends, refresh, configManager, configSyncManager, vault } = await setup(undefined, EMPTY_VAULT);
        refresh();
        configManager.current.saveFavicons = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(2);
        expect(vault().settings.saveFavicons).toBe(false);
    });

    it("a change inside a nested setting is still sent", async () => {
        const { sends, refresh, configManager, configSyncManager } = await setup(undefined, EMPTY_VAULT);
        refresh();
        configManager.current.mruGroup = { "{<{{<<kee-primary>>}}>}": "group" };
        configSyncManager.updateToRemoteConfig(configManager.current);
        expect(sends).toHaveLength(2);
        configManager.current.mruGroup["{<{{<<kee-primary>>}}>}"] = "other";
        configSyncManager.updateToRemoteConfig(configManager.current);
        expect(sends).toHaveLength(3);
    });

    it("does not touch settings stored by a newer version, and keeps the user's own", async () => {
        const vault = { settings: { saveFavicons: false }, version: 9 };
        const { sends, refresh, configManager, configSyncManager, vault: stored } = await setup(undefined, vault);
        for (let i = 0; i < ROUNDS; i++) refresh();
        configManager.current.autoFillForms = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        refresh();
        expect(sends).toHaveLength(0);
        expect(stored()).toEqual({ settings: { saveFavicons: false }, version: 9 });
        expect(configManager.current.saveFavicons).toBe(true);
        expect(configManager.current.autoFillForms).toBe(false);
        expect(configManager.current.version).toBe(8);
    });

    it("stops syncing when a newer version stores its settings later on", async () => {
        const { sends, refresh, configManager, configSyncManager } = await setup(undefined, EMPTY_VAULT);
        refresh();
        expect(sends).toHaveLength(1);
        configSyncManager.updateFromRemoteConfig({ settings: { saveFavicons: false }, version: 9 }, SessionType.Event);
        configManager.current.autoFillForms = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        expect(sends).toHaveLength(1);
        expect(configManager.current.saveFavicons).toBe(true);
    });

    it("raises the version of settings stored by an older version, once", async () => {
        const { sends, refresh, vault } = await setup(undefined, { settings: { saveFavicons: false }, version: 7 });
        for (let i = 0; i < ROUNDS; i++) refresh();
        expect(sends).toHaveLength(1);
        expect(vault().version).toBe(8);
        expect(vault().settings.saveFavicons).toBe(false);
    });
});

describe("loading a config that lacks newer settings", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        vi.doUnmock("../common/ConfigManager");
    });

    async function load(stored: any) {
        const text = JSON.stringify(stored);
        vi.spyOn(chrome.storage.local, "get").mockResolvedValue({ keeConfigPageCount: 1, keeConfigPage0: text } as any);
        const { configManager, defaultConfig } = await import("../common/ConfigManager");
        await configManager.load();
        return { current: configManager.current, defaultConfig };
    }

    it("uses the default of every missing setting", async () => {
        const { current, defaultConfig } = await load({ version: 8 });
        expect(current).toEqual(JSON.parse(JSON.stringify(defaultConfig)));
    });

    it("keeps stored values, including false, 0, empty and null", async () => {
        const stored = { version: 8, saveFavicons: false, notificationCountGeneric: 0, keePassMRUDB: "", autoFillForms: null };
        const { current } = await load(stored);
        expect(current).toMatchObject(stored);
    });

    it("does not share objects with the defaults", async () => {
        const { current, defaultConfig } = await load({ version: 8 });
        expect(current.siteConfig).not.toBe(defaultConfig.siteConfig);
        expect(current.KPRPCStoredKeys).not.toBe(defaultConfig.KPRPCStoredKeys);
    });

    it("migrates an old config before filling in defaults", async () => {
        const { current } = await load({ version: 6, notificationCountSavePassword: 9, KPRPCStoredKeys: {} });
        expect(current.version).toBe(8);
        expect(current.notificationCountSavePassword).toBe(6);
        expect(current.searchAllOpenDBs).toBe(true);
    });
});
