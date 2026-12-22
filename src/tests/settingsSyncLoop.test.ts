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
    async function setup(stored: any, vault: any, options: { base?: any } = {}) {
        const sends: any[] = [];
        let locked = false;
        const updateAddonSettings = vi.fn(async (settings: any, version: number) => {
            const wire = JSON.parse(JSON.stringify({ settings, version }));
            sends.push(wire);
            // Kee Vault 2 refuses every write while the vault is locked
            if (locked) return [{ sessionType: SessionType.Event, resultWrapper: { error: { message: "No database is open." } } }];
            vault = { settings: { ...vault.settings, ...wire.settings }, version };
            return [{ sessionType: SessionType.Event, resultWrapper: { result: null } }];
        });
        const state = { KeePassDatabases: [] as any[] };
        vi.doMock("../background/KF", () => ({ kee: { KeePassRPC: { updateAddonSettings }, store: { state } } }));
        const storage = new Map<string, any>();
        if (stored !== undefined) {
            storage.set("keeConfigPageCount", 1);
            storage.set("keeConfigPage0", JSON.stringify(stored));
        }
        if (options.base) storage.set("keeSettingsSyncBase", JSON.parse(JSON.stringify(options.base)));
        vi.spyOn(chrome.storage.local, "get").mockImplementation((async (keys?: any) => {
            const wanted = keys == null ? [...storage.keys()] : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
            const out = {};
            for (const key of wanted) if (storage.has(key)) out[key] = JSON.parse(JSON.stringify(storage.get(key)));
            return out;
        }) as any);
        vi.spyOn(chrome.storage.local, "set").mockImplementation((async (values: any) => {
            for (const [key, value] of Object.entries(values)) storage.set(key, JSON.parse(JSON.stringify(value)));
        }) as any);
        const { configManager } = await import("../common/ConfigManager");
        await configManager.load();
        const { configSyncManager } = await import("../background/ConfigSyncManager");
        await configSyncManager.init();

        // One database refresh: the vault's settings and databases arrive and the config is saved, which runs the change
        // listener. A locked vault reports no database and the settings it had when it was last open.
        const refresh = async () => {
            state.KeePassDatabases = locked ? [] : [{ fileName: "keevault:abc", sessionType: SessionType.Event }];
            configSyncManager.updateFromRemoteConfig(
                JSON.parse(JSON.stringify(vault)),
                SessionType.Event,
                locked ? null : JSON.stringify(["keevault:abc"])
            );
            configSyncManager.updateToRemoteConfig(configManager.current);
            await flush();
        };
        // The user changes a setting: the config change listener runs
        const change = async (changes: any) => {
            Object.assign(configManager.current, changes);
            configSyncManager.updateToRemoteConfig(configManager.current);
            await flush();
        };
        return {
            sends,
            refresh,
            change,
            configManager,
            configSyncManager,
            vault: () => vault,
            setVault: (v: any) => (vault = v),
            base: () => storage.get("keeSettingsSyncBase"),
            // Kee Vault signals the lock, and the refresh that follows reports no database
            lock: () => {
                locked = true;
                state.KeePassDatabases = [];
            },
            unlock: () => (locked = false)
        };
    }

    async function flush() {
        for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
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
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(1);
    });

    it("a profile from before a synced setting existed sends the settings once", async () => {
        const stored = await savedConfig({ mruGroup: { a: "b" }, autoFillFieldsWithExistingValue: undefined });
        const { sends, refresh } = await setup(stored, EMPTY_VAULT);
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(1);
        expect(sends[0].settings.autoFillFieldsWithExistingValue).toBe(false);
    });

    it("a setting that only another add-on version knows does not cause sends", async () => {
        const first = await setup(undefined, EMPTY_VAULT);
        await first.refresh();
        const vault = first.vault();
        vault.settings.settingFromTheFuture = true;
        vi.resetModules();
        const { sends, refresh } = await setup(undefined, vault);
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(0);
        expect(vault.settings.settingFromTheFuture).toBe(true);
    });

    it("a vault without one of our settings is sent them once", async () => {
        const first = await setup(undefined, EMPTY_VAULT);
        await first.refresh();
        const vault = first.vault();
        delete vault.settings.saveFavicons;
        vi.resetModules();
        const { sends, refresh } = await setup(undefined, vault);
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(1);
        expect(sends[0].settings.saveFavicons).toBe(true);
    });

    it("a real change is still sent, once", async () => {
        const { sends, refresh, configManager, configSyncManager, vault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        configManager.current.saveFavicons = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(2);
        expect(vault().settings.saveFavicons).toBe(false);
    });

    it("a change inside a nested setting is still sent", async () => {
        const { sends, refresh, configManager, configSyncManager } = await setup(undefined, EMPTY_VAULT);
        await refresh();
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
        for (let i = 0; i < ROUNDS; i++) await refresh();
        configManager.current.autoFillForms = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        await refresh();
        expect(sends).toHaveLength(0);
        expect(stored()).toEqual({ settings: { saveFavicons: false }, version: 9 });
        expect(configManager.current.saveFavicons).toBe(true);
        expect(configManager.current.autoFillForms).toBe(false);
        expect(configManager.current.version).toBe(8);
    });

    it("stops syncing when a newer version stores its settings later on", async () => {
        const { sends, refresh, configManager, configSyncManager } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        expect(sends).toHaveLength(1);
        configSyncManager.updateFromRemoteConfig({ settings: { saveFavicons: false }, version: 9 }, SessionType.Event, JSON.stringify(["keevault:abc"]));
        configManager.current.autoFillForms = false;
        configSyncManager.updateToRemoteConfig(configManager.current);
        expect(sends).toHaveLength(1);
        expect(configManager.current.saveFavicons).toBe(true);
    });

    it("raises the version of settings stored by an older version, once", async () => {
        const { sends, refresh, vault } = await setup(undefined, { settings: { saveFavicons: false }, version: 7 });
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(1);
        expect(vault().version).toBe(8);
        expect(vault().settings.saveFavicons).toBe(false);
    });

    // A1: nothing is sent to a session with no database open
    it("a locked Kee Vault 2 that reports no settings stored is sent nothing", async () => {
        const { sends, refresh, lock, configSyncManager, base } = await setup(undefined, EMPTY_VAULT);
        lock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(0);
        expect((configSyncManager as any).lastKnownSynced ?? null).toBeNull();
        expect(base()).toBeUndefined();
    });

    it("an unlocked vault that reports no settings stored is sent them once, after it was locked", async () => {
        const { sends, refresh, lock, unlock, vault } = await setup(undefined, EMPTY_VAULT);
        lock();
        await refresh();
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(1);
        expect(vault().version).toBe(8);
    });

    it("an empty vault is sent our settings even when no save reports a change (Chromium)", async () => {
        const { sends, configSyncManager, configManager } = await setup(undefined, EMPTY_VAULT);
        const { kee } = (await import("../background/KF")) as any;
        kee.store.state.KeePassDatabases = [{ fileName: "keevault:abc", sessionType: SessionType.Event }];
        configSyncManager.updateFromRemoteConfig(EMPTY_VAULT, SessionType.Event, JSON.stringify(["keevault:abc"]));
        await flush();
        expect(sends).toHaveLength(1);
        expect(sends[0].settings.saveFavicons).toBe(configManager.current.saveFavicons);
    });

    it("a vault locked again after unlock is sent nothing when a setting changes", async () => {
        const { sends, refresh, change, lock } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        expect(sends).toHaveLength(1);
        lock();
        await change({ saveFavicons: false });
        await refresh();
        expect(sends).toHaveLength(1);
    });

    // Part 2: a change made while not synced is kept and sent
    it("a setting changed while locked survives the unlock and is sent once", async () => {
        const { sends, refresh, change, lock, unlock, configManager, vault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        lock();
        await change({ saveFavicons: false });
        // The locked vault still sends the settings it had: they must not undo the change
        await refresh();
        expect(configManager.current.saveFavicons).toBe(false);
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(configManager.current.saveFavicons).toBe(false);
        expect(vault().settings.saveFavicons).toBe(false);
        expect(sends).toHaveLength(2);
    });

    it("a setting changed in the vault meanwhile is applied, and one changed here is kept", async () => {
        const { sends, refresh, change, lock, unlock, configManager, vault, setVault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        lock();
        await change({ saveFavicons: false });
        setVault({ ...vault(), settings: { ...vault().settings, autoFillForms: false } });
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(configManager.current.saveFavicons).toBe(false);
        expect(configManager.current.autoFillForms).toBe(false);
        expect(vault().settings.saveFavicons).toBe(false);
        expect(vault().settings.autoFillForms).toBe(false);
        expect(sends).toHaveLength(2);
    });

    it("a setting changed on both sides takes the vault's value and sends nothing", async () => {
        const { sends, refresh, change, lock, unlock, configManager, vault, setVault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        lock();
        await change({ currentSearchTermTimeout: 10 });
        setVault({ ...vault(), settings: { ...vault().settings, currentSearchTermTimeout: 99 } });
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(configManager.current.currentSearchTermTimeout).toBe(99);
        expect(sends).toHaveLength(1);
    });

    it("a site rule added while locked is kept, and one added in the vault is applied", async () => {
        const { sends, refresh, change, lock, unlock, configManager, vault, setVault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        const rule = (preventSaveNotification: boolean) => ({
            config: { preventSaveNotification },
            matchWeight: 100,
            source: "User"
        });
        lock();
        const local = JSON.parse(JSON.stringify(configManager.current.siteConfig));
        local.hostExact = { ...local.hostExact, "here.example": rule(true) };
        await change({ siteConfig: local });
        const remote = JSON.parse(JSON.stringify(vault().settings.siteConfig));
        remote.hostExact = { ...remote.hostExact, "there.example": rule(false) };
        setVault({ ...vault(), settings: { ...vault().settings, siteConfig: remote } });
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(configManager.current.siteConfig.hostExact["here.example"]).toEqual(rule(true));
        expect(configManager.current.siteConfig.hostExact["there.example"]).toEqual(rule(false));
        expect(vault().settings.siteConfig.hostExact["here.example"]).toEqual(rule(true));
        expect(vault().settings.siteConfig.hostExact["there.example"]).toEqual(rule(false));
        expect(sends).toHaveLength(2);
    });

    it("an error reply leaves the base alone, so the change is sent again at the next refresh", async () => {
        const { sends, refresh, change, lock, unlock, configSyncManager, configManager, vault, base } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        const before = base();
        // The vault locks between the refresh and the send: the send is refused
        lock();
        (configSyncManager as any).vaultId = JSON.stringify(["keevault:abc"]);
        const { kee } = (await import("../background/KF")) as any;
        kee.store.state.KeePassDatabases = [{ fileName: "keevault:abc", sessionType: SessionType.Event }];
        await change({ saveFavicons: false });
        expect(sends).toHaveLength(2);
        expect(base()).toEqual(before);
        unlock();
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(sends).toHaveLength(3);
        expect(vault().settings.saveFavicons).toBe(false);
        expect(configManager.current.saveFavicons).toBe(false);
    });

    it("the base follows what the vault stored", async () => {
        const { refresh, change, base, vault } = await setup(undefined, EMPTY_VAULT);
        await refresh();
        expect(base().vaultId).toBe(JSON.stringify(["keevault:abc"]));
        expect(base().version).toBe(8);
        await change({ saveFavicons: false });
        expect(base().settings.saveFavicons).toBe(false);
        expect(base().settings).toEqual(vault().settings);
    });

    it("a base for a different vault is not merged: the vault's settings win and the base is replaced", async () => {
        const stored = await savedConfig({ saveFavicons: false });
        const vault = { settings: { saveFavicons: true }, version: 8 };
        const otherBase = { vaultId: JSON.stringify(["keevault:other"]), version: 8, settings: { saveFavicons: true } };
        const { refresh, configManager, base, sends } = await setup(stored, vault, { base: otherBase });
        await refresh();
        expect(configManager.current.saveFavicons).toBe(true);
        expect(base().vaultId).toBe(JSON.stringify(["keevault:abc"]));
        expect(sends.every(s => s.settings.saveFavicons === true)).toBe(true);
    });

    it("a base at a different version is not merged: the vault's settings win", async () => {
        const stored = await savedConfig({ saveFavicons: false });
        const vault = { settings: { saveFavicons: true }, version: 8 };
        const oldBase = { vaultId: JSON.stringify(["keevault:abc"]), version: 7, settings: { saveFavicons: true } };
        const { refresh, configManager, base } = await setup(stored, vault, { base: oldBase });
        await refresh();
        expect(configManager.current.saveFavicons).toBe(true);
        expect(base().version).toBe(8);
    });

    it("a stored base for this vault keeps a change made before the background restarted", async () => {
        const stored = await savedConfig({ saveFavicons: false });
        const vault = { settings: { saveFavicons: true }, version: 8 };
        const sameBase = { vaultId: JSON.stringify(["keevault:abc"]), version: 8, settings: { saveFavicons: true } };
        const { refresh, configManager, vault: stored2, sends } = await setup(stored, vault, { base: sameBase });
        for (let i = 0; i < ROUNDS; i++) await refresh();
        expect(configManager.current.saveFavicons).toBe(false);
        expect(stored2().settings.saveFavicons).toBe(false);
        expect(sends).toHaveLength(1);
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
