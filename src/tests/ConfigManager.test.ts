// ConfigManager site-config behaviour (preferred entry handling and per-site config lookups).
// Each test re-imports the module after vi.resetModules() so the singleton starts empty.
// The global `chrome` stub comes from vitest.setup.js, and @gorhill/publicsuffixlist is inlined
// in vite.config.ts so that it is re-parsed for each fresh module graph.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SiteConfig } from "../common/config";

const urlStringPage1 = "https://www.kee.pm/examplePage?param=whatever";
const urlStringPage2 = "https://www.kee.pm/otherPage";

const urlStringDomain1 = "https://kee.pm";
const urlStringHost1 = "https://www.kee.pm";

const exampleEntryUUID1 = "1111";
const exampleEntryUUID2 = "2222";

describe("ConfigManager site config", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it("resolved site config returns matching uuid with Domain preference set", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.togglePreferredEntryUuid(exampleEntryUUID1, urlStringPage1);
        const result = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        expect(result).toBe(exampleEntryUUID1);
    });

    it("resolved site config returns no matching uuid with no preference set", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        const result = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        expect(result).toBeNull();
    });

    it("resolved site config returns no matching uuid with incorrect Page preference set", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringPage1),
            "Page",
            "Exact",
            "Auto"
        );
        const result = configManager.siteConfigFor(urlStringPage2).preferredEntryUuid;
        expect(result).toBeNull();
    });

    it("removing preferred entry uuid for site config with other settings removes only the preferred entry uuid", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            {
                preferredEntryUuid: exampleEntryUUID1,
                listMatchingCaseSensitive: false,
                preventSaveNotification: true
            } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "Auto"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID1, urlStringDomain1);
        const result = configManager.siteConfigLookupFor("Domain", "Exact")[
            configManager.valueFromUrl(new URL(urlStringDomain1), "Domain")
        ];
        expect(result).toBeDefined();
        expect(result.config).toBeDefined();
        expect(result.config.preferredEntryUuid).toBeNull();
        expect(result.config.listMatchingCaseSensitive).toBe(false);
        expect(result.config.preventSaveNotification).toBe(true);
    });

    it("removing preferred entry uuid for site config with no other settings removes the entire site config definition", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            {
                preferredEntryUuid: exampleEntryUUID1
            } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "Auto"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID1, urlStringDomain1);
        const result = configManager.siteConfigLookupFor("Domain", "Exact")[
            configManager.valueFromUrl(new URL(urlStringDomain1), "Domain")
        ];
        expect(result).toBeUndefined();
    });

    it("removing preferred entry uuid for previously user-edited site config with no other settings removes only the preferred entry uuid", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            {
                preferredEntryUuid: exampleEntryUUID1
            } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "User"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID1, urlStringDomain1);
        const result = configManager.siteConfigLookupFor("Domain", "Exact")[
            configManager.valueFromUrl(new URL(urlStringDomain1), "Domain")
        ];
        expect(result).toBeDefined();
        expect(result.config).toBeDefined();
        expect(result.config.preferredEntryUuid).toBeNull();
    });

    it("setting a matching entry as no longer preferred invokes 'remove' for Domain, Hostname and Page site config definitions", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "Auto"
        );
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringHost1),
            "Host",
            "Exact",
            "Auto"
        );
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringPage1),
            "Page",
            "Exact",
            "Auto"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID1, urlStringPage1);
        const resultVisible = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        const resultDefunctDomainConfigRemoved = configManager.siteConfigLookupFor("Domain", "Exact")[
            configManager.valueFromUrl(new URL(urlStringDomain1), "Domain")
        ];
        const resultDefunctHostConfigRemoved = configManager.siteConfigLookupFor("Host", "Exact")[
            configManager.valueFromUrl(new URL(urlStringHost1), "Host")
        ];
        const resultDefunctPageConfigRemoved = configManager.siteConfigLookupFor("Page", "Exact")[
            configManager.valueFromUrl(new URL(urlStringPage1), "Page")
        ];
        expect(resultVisible).toBeNull();
        expect(resultDefunctDomainConfigRemoved).toBeUndefined();
        expect(resultDefunctHostConfigRemoved).toBeUndefined();
        expect(resultDefunctPageConfigRemoved).toBeUndefined();
    });

    it("setting new matching entry as preferred invokes 'remove' for all config settings that can determine the current preferred entry if they are equally or more specific than the configured target", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "Auto"
        );
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringHost1),
            "Host",
            "Exact",
            "Auto"
        );
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringPage1),
            "Page",
            "Exact",
            "Auto"
        );
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID2 } as SiteConfig,
            new URL(urlStringPage2),
            "Page",
            "Exact",
            "Auto"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID2, urlStringPage1);
        const resultVisible = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        const resultOtherVisibleStillCorrect = configManager.siteConfigFor(urlStringPage2)
            .preferredEntryUuid;
        const resultDefunctHostConfigRemoved = configManager.siteConfigLookupFor("Host", "Exact")[
            configManager.valueFromUrl(new URL(urlStringHost1), "Host")
        ];
        const resultDefunctPageConfigRemoved = configManager.siteConfigLookupFor("Page", "Exact")[
            configManager.valueFromUrl(new URL(urlStringPage1), "Page")
        ];
        expect(resultVisible).toBe(exampleEntryUUID2);
        expect(resultOtherVisibleStillCorrect).toBe(exampleEntryUUID2);
        expect(resultDefunctHostConfigRemoved).toBeUndefined();
        expect(resultDefunctPageConfigRemoved).toBeUndefined();
    });

    it("setting new matching entry as preferred updates an existing Exact per site config definition", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.addSiteConfigParameters(
            { preferredEntryUuid: exampleEntryUUID1 } as SiteConfig,
            new URL(urlStringDomain1),
            "Domain",
            "Exact",
            "Auto"
        );
        configManager.togglePreferredEntryUuid(exampleEntryUUID2, urlStringPage1);
        const result = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        expect(result).toBe(exampleEntryUUID2);
    });

    it("setting new matching entry as preferred creates new Exact per site config definition", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        configManager.togglePreferredEntryUuid(exampleEntryUUID2, urlStringPage1);
        const resultVisible = configManager.siteConfigFor(urlStringPage1).preferredEntryUuid;
        const resultDomainConfigCreated = configManager.siteConfigLookupFor("Domain", "Exact")[
            configManager.valueFromUrl(new URL(urlStringDomain1), "Domain")
        ];
        expect(resultVisible).toBe(exampleEntryUUID2);
        expect(resultDomainConfigCreated).toBeDefined();
        expect(resultDomainConfigCreated.source).toBe("Auto");
    });
});

describe("ConfigManager KeeFox config migration", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
    });

    it("saves config loaded from keefoxConfigPage keys under the new keys, then removes the old ones", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        const oldConfig = JSON.stringify({ ...configManager.current, version: 7, KPRPCStoredKeys: {} });
        const half = Math.ceil(oldConfig.length / 2);
        vi.spyOn(chrome.storage.local, "get").mockResolvedValueOnce({
            keefoxConfigPageCount: 2,
            keefoxConfigPage0: oldConfig.substring(0, half),
            keefoxConfigPage1: oldConfig.substring(half),
            unrelated: "keep me"
        } as any);
        const set = vi.spyOn(chrome.storage.local, "set");
        const remove = vi.spyOn(chrome.storage.local, "remove");

        await configManager.load();

        expect(set).toHaveBeenCalledWith(expect.objectContaining({ keeConfigPageCount: expect.any(Number) }));
        expect(remove).toHaveBeenCalledTimes(1);
        expect((remove.mock.calls[0][0] as string[]).sort()).toEqual(
            ["keefoxConfigPage0", "keefoxConfigPage1", "keefoxConfigPageCount"]
        );
        expect(set.mock.invocationCallOrder.at(-1)).toBeLessThan(remove.mock.invocationCallOrder[0]);
    });

    it("removes leftover keefoxConfigPage keys when config is already under the new keys", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        const config = JSON.stringify(configManager.current);
        vi.spyOn(chrome.storage.local, "get").mockResolvedValueOnce({
            keeConfigPageCount: 1,
            keeConfigPage0: config,
            keefoxConfigPageCount: 1,
            keefoxConfigPage0: config
        } as any);
        const remove = vi.spyOn(chrome.storage.local, "remove");

        await configManager.load();

        expect(remove).toHaveBeenCalledWith(["keefoxConfigPageCount", "keefoxConfigPage0"]);
    });

    it("does not touch storage when there is no KeeFox data", async () => {
        const configManager = (await import("../common/ConfigManager")).configManager;
        vi.spyOn(chrome.storage.local, "get").mockResolvedValueOnce({
            keeConfigPageCount: 1,
            keeConfigPage0: JSON.stringify(configManager.current)
        } as any);
        const remove = vi.spyOn(chrome.storage.local, "remove");

        await configManager.load();

        expect(remove).not.toHaveBeenCalled();
    });
});
