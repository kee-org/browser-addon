// The three-way merge of synced settings: base (what Kee last knew the vault held), local and remote.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mergeSiteConfig, mergeSyncedSettings } from "../background/settingsSyncMerge";
import { KeeLog } from "../common/Logger";

const KEYS = ["saveFavicons", "logLevel", "mruGroup", "siteConfig"];

function node(preventSaveNotification: boolean, matchWeight = 100) {
    return { config: { preventSaveNotification }, matchWeight, source: "User" };
}

describe("mergeSyncedSettings: one setting (M2)", () => {
    beforeEach(() => vi.restoreAllMocks());

    it("local same as base: the vault's value, changed or not", () => {
        expect(mergeSyncedSettings({ logLevel: 2 }, { logLevel: 2 }, { logLevel: 4 }, KEYS)).toEqual({
            settings: { logLevel: 4 },
            keptLocal: false
        });
        expect(mergeSyncedSettings({ logLevel: 2 }, { logLevel: 2 }, { logLevel: 2 }, KEYS)).toEqual({
            settings: { logLevel: 2 },
            keptLocal: false
        });
    });

    it("changed here only: the local value is kept and must be sent", () => {
        expect(mergeSyncedSettings({ logLevel: 2 }, { logLevel: 3 }, { logLevel: 2 }, KEYS)).toEqual({
            settings: { logLevel: 3 },
            keptLocal: true
        });
    });

    it("changed on both sides to the same value: they agree, nothing to send", () => {
        expect(mergeSyncedSettings({ logLevel: 2 }, { logLevel: 3 }, { logLevel: 3 }, KEYS)).toEqual({
            settings: { logLevel: 3 },
            keptLocal: false
        });
    });

    it("changed on both sides to different values: the vault wins, and only the key name is logged", () => {
        const info = vi.spyOn(KeeLog, "info").mockImplementation(() => undefined);
        expect(
            mergeSyncedSettings({ mruGroup: { a: "1" } }, { mruGroup: { a: "secret-2" } }, { mruGroup: { a: "secret-3" } }, KEYS)
        ).toEqual({ settings: { mruGroup: { a: "secret-3" } }, keptLocal: false });
        expect(info).toHaveBeenCalledTimes(1);
        expect(info.mock.calls[0][0]).toContain("mruGroup");
        expect(info.mock.calls[0][0]).not.toContain("secret");
    });

    it("a key missing from the base counts as absent", () => {
        expect(mergeSyncedSettings({}, { saveFavicons: false }, { saveFavicons: true }, KEYS).settings).toEqual({
            saveFavicons: true
        });
    });

    it("a key the vault lacks keeps the local value, which must be sent", () => {
        const result = mergeSyncedSettings({}, { saveFavicons: false }, {}, KEYS);
        expect(result.settings).toEqual({ saveFavicons: false });
        expect(result.keptLocal).toBe(true);
    });

    it("a key the vault lost while it was unchanged here keeps the local value", () => {
        const result = mergeSyncedSettings({ saveFavicons: false }, { saveFavicons: false }, {}, KEYS);
        expect(result.settings).not.toHaveProperty("saveFavicons");
        expect(result.keptLocal).toBe(true);
    });

    it("settings that only another add-on version knows are applied as they are", () => {
        expect(mergeSyncedSettings({}, {}, { settingFromTheFuture: 1 } as any, KEYS)).toEqual({
            settings: { settingFromTheFuture: 1 },
            keptLocal: false
        });
    });

    it("a vault without siteConfig leaves the local one alone", () => {
        const local = { siteConfig: { hostExact: { "a.example": node(true) } } } as any;
        const result = mergeSyncedSettings({}, local, {}, KEYS);
        expect(result.settings).not.toHaveProperty("siteConfig");
        expect(result.keptLocal).toBe(true);
    });
});

describe("mergeSiteConfig: one site rule (M3)", () => {
    const A = node(true);
    const B = node(false);
    const C = node(true, 5);

    const merge = (base: any, local: any, remote: any) =>
        mergeSiteConfig(
            base === undefined ? {} : ({ hostExact: { "x.example": base } } as any),
            local === undefined ? { hostExact: {} } : ({ hostExact: { "x.example": local } } as any),
            remote === undefined ? { hostExact: {} } : ({ hostExact: { "x.example": remote } } as any)
        ).hostExact["x.example"];

    it("added here: kept", () => expect(merge(undefined, A, undefined)).toEqual(A));
    it("added in the vault: taken", () => expect(merge(undefined, undefined, A)).toEqual(A));
    it("added on both sides, different: the vault's", () => expect(merge(undefined, A, B)).toEqual(B));
    it("added on both sides, the same: kept", () => expect(merge(undefined, A, A)).toEqual(A));
    it("deleted here: deleted", () => expect(merge(A, undefined, A)).toBeUndefined());
    it("deleted here, changed in the vault: the vault's", () => expect(merge(A, undefined, B)).toEqual(B));
    it("deleted in the vault: deleted", () => expect(merge(A, A, undefined)).toBeUndefined());
    it("changed here, deleted in the vault: deleted (the vault wins)", () => expect(merge(A, B, undefined)).toBeUndefined());
    it("changed here only: kept", () => expect(merge(A, B, A)).toEqual(B));
    it("changed in the vault only: taken", () => expect(merge(A, A, B)).toEqual(B));
    it("changed on both sides, different: the vault's", () => expect(merge(A, B, C)).toEqual(C));
    it("unchanged: kept", () => expect(merge(A, A, A)).toEqual(A));

    it("merges every site and every lookup key on its own", () => {
        const base = { hostExact: { "a.example": A, "b.example": A }, pagePrefix: {} } as any;
        const local = { hostExact: { "a.example": B, "b.example": A }, pagePrefix: { "https://l.example/": A } } as any;
        const remote = { hostExact: { "a.example": A, "b.example": C }, pagePrefix: {}, domainExact: { "r.example": A } } as any;
        expect(mergeSiteConfig(base, local, remote)).toEqual({
            hostExact: { "a.example": B, "b.example": C },
            pagePrefix: { "https://l.example/": A },
            domainExact: { "r.example": A }
        });
    });

    it("logs the lookup key of a conflict but never the site", () => {
        const info = vi.spyOn(KeeLog, "info").mockImplementation(() => undefined);
        merge(A, B, C);
        expect(info.mock.calls[0][0]).toContain("hostExact");
        expect(info.mock.calls[0][0]).not.toContain("x.example");
        info.mockRestore();
    });

    it("a site rule kept from here makes the merged settings differ from the vault's", () => {
        const result = mergeSyncedSettings(
            { siteConfig: { hostExact: {} } } as any,
            { siteConfig: { hostExact: { "a.example": A } } } as any,
            { siteConfig: { hostExact: {} } } as any,
            KEYS
        );
        expect(result.settings.siteConfig).toEqual({ hostExact: { "a.example": A } });
        expect(result.keptLocal).toBe(true);
    });
});

describe("the sync state is not a config change", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        vi.doUnmock("../common/ConfigManager");
    });

    it("a change to the sync state alone does not reload the config or run the change listeners", async () => {
        const addListener = vi.spyOn(chrome.storage.onChanged, "addListener");
        const { configManager } = await import("../common/ConfigManager");
        const onStorageChange = addListener.mock.calls[0][0] as any;
        const reload = vi.spyOn(configManager, "reload").mockImplementation(() => undefined);
        onStorageChange({ keeSettingsSyncBase: { newValue: {} } }, "local");
        expect(reload).not.toHaveBeenCalled();
        onStorageChange({ keeSettingsSyncBase: { newValue: {} }, keeConfigPage0: { newValue: "{}" } }, "local");
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
