// The passkeysEnabled and passkeysDisabled settings are local decisions and must never be sent to
// Kee Vault (PASSKEYS_PLAN 15.4). ConfigSyncManager only sends its whitelisted settings, so these
// tests check that the whitelist excludes them, end to end through updateToRemoteConfig.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionType } from "../common/SessionType";

const updateAddonSettings = vi.fn();
const setASAP = vi.fn();
const migrate = vi.fn();
const configManagerCurrent: any = { version: 8 };
const storageSet = vi.fn(async (_values: any) => undefined);
const VAULT_ID = JSON.stringify(["keevault:abc"]);
// The sync session has an open database, so settings may be sent
const store = { state: { KeePassDatabases: [{ fileName: "keevault:abc", sessionType: SessionType.Event }] } };

async function load() {
    vi.resetModules();
    updateAddonSettings.mockClear();
    setASAP.mockClear();
    migrate.mockClear();
    for (const key of Object.keys(configManagerCurrent)) delete configManagerCurrent[key];
    configManagerCurrent.version = 8;
    storageSet.mockClear();
    vi.spyOn(chrome.storage.local, "set").mockImplementation(storageSet as any);
    vi.doMock("../background/KF", () => ({ kee: { KeePassRPC: { updateAddonSettings }, store } }));
    vi.doMock("../common/ConfigManager", () => ({
        configManager: { current: configManagerCurrent, setASAP, migrateFromRemoteToLatestVersion: migrate }
    }));
    const { configSyncManager } = await import("../background/ConfigSyncManager");
    return configSyncManager as any;
}

// Enables syncing via a Kee Vault 2 style empty config, which needs no settings to be applied.
function enableSync(csm: any) {
    csm.updateFromRemoteConfig({ settings: {}, version: -1 }, SessionType.Event);
}

describe("passkey settings stay local (PASSKEYS_PLAN 15.4)", () => {
    beforeEach(() => {
        vi.doUnmock("../background/ConfigSyncManager");
    });

    it("passkeysEnabled is not sent to Kee Vault, even when it is on", async () => {
        const csm = await load();
        enableSync(csm);
        csm.updateToRemoteConfig({ version: 8, logLevel: 3, passkeysEnabled: true } as any);
        expect(updateAddonSettings).toHaveBeenCalledTimes(1);
        const [sent] = updateAddonSettings.mock.calls[0];
        expect(sent).not.toHaveProperty("passkeysEnabled");
        expect(sent).toHaveProperty("logLevel", 3);
    });

    it("passkeysDisabled (per site) is not sent to Kee Vault, but the rest of the site config is", async () => {
        const csm = await load();
        enableSync(csm);
        csm.updateToRemoteConfig({
            version: 8,
            logLevel: 3,
            siteConfig: {
                domainExact: {
                    "example.com": {
                        config: { passkeysDisabled: true, preventSaveNotification: true },
                        matchWeight: 1,
                        source: "User"
                    }
                }
            }
        } as any);
        expect(updateAddonSettings).toHaveBeenCalledTimes(1);
        const [sent] = updateAddonSettings.mock.calls[0];
        const node = sent.siteConfig.domainExact["example.com"];
        expect(node.config).not.toHaveProperty("passkeysDisabled");
        expect(node.config).toHaveProperty("preventSaveNotification", true);
    });

    it("a remote site config keeps this browser's passkeysDisabled flags", async () => {
        const csm = await load();
        // Local state: the user has disabled passkeys on example.com
        configManagerCurrent.siteConfig = {
            domainExact: {
                "example.com": { config: { passkeysDisabled: true }, matchWeight: 1, source: "User" }
            }
        };
        csm.updateFromRemoteConfig(
            {
                settings: {
                    siteConfig: {
                        domainExact: {
                            "example.com": { config: { preventSaveNotification: true }, matchWeight: 1, source: "User" }
                        }
                    }
                },
                version: 8
            },
            SessionType.Event,
            VAULT_ID
        );
        const applied = setASAP.mock.calls[0][0];
        expect(applied.siteConfig.domainExact["example.com"].config).toEqual({
            preventSaveNotification: true,
            passkeysDisabled: true
        });
    });

    it("passkeysAutoUpgrade (F4) is not sent to Kee Vault, and a remote config never sets it locally", async () => {
        const csm = await load();
        enableSync(csm);
        csm.updateToRemoteConfig({ version: 8, logLevel: 3, passkeysAutoUpgrade: true } as any);
        expect(updateAddonSettings).toHaveBeenCalledTimes(1);
        expect(updateAddonSettings.mock.calls[0][0]).not.toHaveProperty("passkeysAutoUpgrade");
        csm.updateFromRemoteConfig({ settings: { logLevel: 3, passkeysAutoUpgrade: true }, version: 8 }, SessionType.Event, VAULT_ID);
        expect(setASAP.mock.calls[0][0]).not.toHaveProperty("passkeysAutoUpgrade");
    });

    it("a remote config never sets passkeysEnabled locally", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig({ settings: { logLevel: 3 }, version: 8 }, SessionType.Event, VAULT_ID);
        expect(setASAP).toHaveBeenCalledWith({ logLevel: 3 });
        expect(setASAP.mock.calls[0][0]).not.toHaveProperty("passkeysEnabled");
    });

    it("a site added here while out of sync keeps its passkeysDisabled flag through the merge, and the flag is never stored in the sync state", async () => {
        const csm = await load();
        const node = (config: any) => ({ config, matchWeight: 1, source: "User" });
        // What Kee last knew the vault held: no site rules
        csm.base = { vaultId: VAULT_ID, version: 8, settings: { siteConfig: { domainExact: {} } } };
        // Added here while the vault was locked
        configManagerCurrent.siteConfig = {
            domainExact: { "example.com": node({ passkeysDisabled: true, preventSaveNotification: true }) }
        };
        csm.updateFromRemoteConfig({ settings: { siteConfig: { domainExact: {} } }, version: 8 }, SessionType.Event, VAULT_ID);
        const applied = setASAP.mock.calls[0][0];
        expect(applied.siteConfig.domainExact["example.com"].config).toEqual({
            passkeysDisabled: true,
            preventSaveNotification: true
        });
        for (const [values] of storageSet.mock.calls) {
            expect(JSON.stringify(values)).not.toContain("passkeysDisabled");
        }
    });

    it("a remote site config carrying a passkeysDisabled flag does not store it in the sync state", async () => {
        const csm = await load();
        csm.updateFromRemoteConfig(
            {
                settings: {
                    siteConfig: { domainExact: { "example.com": { config: { passkeysDisabled: true }, matchWeight: 1, source: "User" } } }
                },
                version: 8
            },
            SessionType.Event,
            VAULT_ID
        );
        expect(storageSet).toHaveBeenCalled();
        for (const [values] of storageSet.mock.calls) {
            expect(JSON.stringify(values)).not.toContain("passkeysDisabled");
        }
    });
});
