import { Config, SiteConfigIndex } from "../common/config";
import { configManager } from "../common/ConfigManager";
import { KeeLog } from "../common/Logger";
import { SessionType } from "../common/SessionType";
import { SETTINGS_SYNC_BASE_KEY } from "../common/settingsSyncStorage";
import { deepEqual } from "../common/utils";
import { kee } from "./KF";
import { mergeSyncedSettings } from "./settingsSyncMerge";

type RemoteConfig = { settings: Partial<Config>; version: number };

// What Kee last knew the vault held, kept in chrome.storage.local outside the config pages, so that writing it never
// counts as a settings change. vaultId names the vault (see jsonrpcClient.getAllDatabases); settings has only the keys
// we sync, as JSON produces them.
export type SettingsSyncBase = { vaultId: string; version: number; settings: Partial<Config> };

// Site config keys that are local decisions and never leave this browser (PASSKEYS_PLAN 15.4).
const LOCAL_ONLY_SITE_FLAGS = ["passkeysDisabled"] as const;
// Passkey decisions of this browser only (PASSKEYS_PLAN 15.4, PASSKEYS_V2 4.4). Never sent to Kee Vault, and a remote
// config never sets them here.
const LOCAL_ONLY_SETTINGS = ["passkeysEnabled", "passkeysAutoUpgrade"] as const;
const SITE_LOOKUP_KEYS = [
    "domainRegex",
    "domainExact",
    "domainPrefix",
    "hostRegex",
    "hostExact",
    "hostPrefix",
    "pageRegex",
    "pageExact",
    "pagePrefix"
] as const;

// Copy of the site config without the local-only flags, for sending to Kee Vault.
function stripLocalSiteFlags(siteConfig: SiteConfigIndex): SiteConfigIndex {
    const copy: SiteConfigIndex = JSON.parse(JSON.stringify(siteConfig ?? {}));
    for (const key of SITE_LOOKUP_KEYS) {
        const lookup = copy[key];
        if (!lookup) continue;
        for (const node of Object.values(lookup)) {
            for (const flag of LOCAL_ONLY_SITE_FLAGS) {
                if (node?.config) delete node.config[flag];
            }
        }
    }
    return copy;
}

// Puts this browser's local-only site flags back onto a site config received from Kee Vault,
// so a remote update never clears them.
function restoreLocalSiteFlags(remote: SiteConfigIndex, local: SiteConfigIndex) {
    if (!remote || !local) return;
    for (const key of SITE_LOOKUP_KEYS) {
        const remoteLookup = remote[key];
        const localLookup = local[key];
        if (!remoteLookup || !localLookup) continue;
        for (const [name, node] of Object.entries(remoteLookup)) {
            const localConfig = localLookup[name]?.config;
            if (!node?.config || !localConfig) continue;
            for (const flag of LOCAL_ONLY_SITE_FLAGS) {
                if (localConfig[flag] !== undefined) node.config[flag] = localConfig[flag];
            }
        }
    }
}

// Other items will not be synced remotely. This minimises risk when one addon instance is upgraded before another
// because we may need to perform type checks and/or coercion between stored values and those running in the new
// add-on version
function syncableSettingsOf(settings: Config) {
    return {
        autoFillForms: settings.autoFillForms,
        autoFillFormsWithMultipleMatches: settings.autoFillFormsWithMultipleMatches,
        autoSubmitForms: settings.autoSubmitForms,
        autoSubmitMatchedForms: settings.autoSubmitMatchedForms,
        listAllOpenDBs: settings.listAllOpenDBs,
        logLevel: settings.logLevel,
        mruGroup: settings.mruGroup,
        notifyWhenEntryUpdated: settings.notifyWhenEntryUpdated,
        overWriteFieldsAutomatically: settings.overWriteFieldsAutomatically,
        rememberMRUDB: settings.rememberMRUDB,
        rememberMRUGroup: settings.rememberMRUGroup,
        saveFavicons: settings.saveFavicons,
        searchAllOpenDBs: settings.searchAllOpenDBs,
        siteConfig: stripLocalSiteFlags(settings.siteConfig),
        autoSubmitNetworkAuthWithSingleMatch: settings.autoSubmitNetworkAuthWithSingleMatch,
        notificationCountGeneric: settings.notificationCountGeneric,
        notificationCountSavePassword: settings.notificationCountSavePassword,
        currentSearchTermTimeout: settings.currentSearchTermTimeout,
        animateWhenOfferingSave: settings.animateWhenOfferingSave,
        manualSubmitOverrideProhibited: !!settings.manualSubmitOverrideProhibited,
        autoFillFieldsWithExistingValue: settings.autoFillFieldsWithExistingValue,
        rememberSignInFlow: settings.rememberSignInFlow
    };
}

export const SYNCED_KEYS = Object.keys(syncableSettingsOf({} as Config));

// What is really sent: JSON has no undefined, so a setting without a value is left out. Comparing anything else with
// what the vault sent (which came from JSON) finds a difference that sending can never remove.
function toSyncableConfig(settings: Config): RemoteConfig {
    return JSON.parse(JSON.stringify({ settings: syncableSettingsOf(settings), version: settings.version }));
}

// The keys we sync, from settings that came from JSON, without the local-only site flags
function pickSynced(settings: Partial<Config>): Partial<Config> {
    const picked: Partial<Config> = {};
    for (const key of SYNCED_KEYS) {
        if (settings?.[key] !== undefined) picked[key] = settings[key];
    }
    if (picked.siteConfig) picked.siteConfig = stripLocalSiteFlags(picked.siteConfig);
    return JSON.parse(JSON.stringify(picked));
}

function isValidBase(value: any): value is SettingsSyncBase {
    return (
        !!value &&
        typeof value.vaultId === "string" &&
        typeof value.version === "number" &&
        !!value.settings &&
        typeof value.settings === "object"
    );
}

class ConfigSyncManager {
    private static instance: ConfigSyncManager;
    private lastKnownSynced: RemoteConfig;
    private enabled = false;
    // The session type that provided the settings we are currently synced with. The event and
    // WebSocket sessions may be connected to different vaults so lastKnownSynced is only
    // meaningful for one source at a time.
    private source: SessionType | null = null;
    // The vault the source reported in its latest refresh, or null when it reported no open database
    private vaultId: string | null = null;
    private base: SettingsSyncBase | null = null;
    private baseLoaded = false;

    private constructor() {
        // private constructor to prevent direct instantiation
      }

      public static getInstance(): ConfigSyncManager {
        if (!ConfigSyncManager.instance) {
          ConfigSyncManager.instance = new ConfigSyncManager();
        }
        return ConfigSyncManager.instance;
      }

    // Loads the base of the three-way merge. Until it has loaded, the vault's settings win, as they did before the merge.
    public async init() {
        try {
            const stored = await chrome.storage.local.get(SETTINGS_SYNC_BASE_KEY);
            const base = stored?.[SETTINGS_SYNC_BASE_KEY];
            // A base written meanwhile is newer than the stored one
            if (!this.baseLoaded) this.base = isValidBase(base) ? base : null;
        } catch (e) {
            KeeLog.warn(`Settings sync: the sync state could not be read (${e?.message})`);
        } finally {
            this.baseLoaded = true;
        }
    }

    private persistBase(base: SettingsSyncBase) {
        this.base = base;
        this.baseLoaded = true;
        chrome.storage.local
            .set({ [SETTINGS_SYNC_BASE_KEY]: base })
            ?.catch?.(e => KeeLog.warn(`Settings sync: the sync state could not be stored (${e?.message})`));
    }

    // Sends our settings once the refresh in progress has finished and the save given has completed, so that the
    // database list is current (see syncSessionHasOpenDatabase). Chromium reports no storage change for a save that
    // changes nothing, so the change listener can't be relied on to send them.
    private sendAfterRefresh(saved: Promise<unknown> = Promise.resolve()) {
        saved
            .then(() => this.updateToRemoteConfig(configManager.current))
            .catch(e => KeeLog.warn(`Settings sync: the settings could not be sent (${e?.message})`));
    }

    // vaultId names the databases the source reported in this refresh, or is null when it reported none.
    public updateFromRemoteConfig(config: RemoteConfig, source: SessionType, vaultId: string | null = null) {
        // A different source may be connected to a different vault so anything we
        // cached about the previous one can't be trusted. reset() clears source too.
        if (this.source !== source) {
            this.reset();
            this.source = source;
        }
        this.vaultId = vaultId;

        // Will be falsy if a user is not logged in to a DB in Kee Vault
        // or an add-on or page update is required
        if (!config || !config.settings || !config.version) {
            return;
        }

        // Kee Vault 2 sends { settings: {}, version: -1 } when it has nothing stored. There is
        // nothing to apply, but syncing is supported so our settings are sent, once a database is open.
        if (config.version < 0) {
            this.enabled = true;
            if (vaultId) {
                this.persistBase({ vaultId, version: config.version, settings: {} });
                this.sendAfterRefresh();
            }
            return;
        }

        // A newer add-on stored these settings, so their meaning may have changed. We can't read them safely, and sending
        // ours would lower the version: the newer add-on would then raise it again, and so on. So nothing is synced until
        // this add-on is updated. Applying them without sending would undo the user's changes here at every refresh.
        if (config.version > configManager.current.version) {
            KeeLog.info("Settings sync is paused because a newer version of Kee stored the settings in the vault.");
            this.enabled = false;
            this.lastKnownSynced = null;
            return;
        }

        if (config.version !== configManager.current.version) {
            configManager.migrateFromRemoteToLatestVersion();
        }

        // No point processing potential config changes if we have yet to
        // hear that our connected session supports that feature
        this.enabled = true;

        // Clone so changes via references later can't affect later comparison
        this.lastKnownSynced = JSON.parse(JSON.stringify(config));

        // No database is open in this session, for example a vault locked again, which still sends the settings it had
        // when it was open. They were applied then, and applying them again would undo changes made here since. Nothing
        // is sent either (see updateToRemoteConfig), so such changes are merged at the next refresh with a database open.
        if (!vaultId) return;

        const remote: Partial<Config> = JSON.parse(JSON.stringify(config.settings));
        // The local-only flags never leave this browser, so the vault's copy should have none. Its sites are compared
        // with ours without them.
        if (remote.siteConfig) remote.siteConfig = stripLocalSiteFlags(remote.siteConfig);
        // A remote config never sets this browser's own passkey decisions
        for (const key of LOCAL_ONLY_SETTINGS) delete remote[key];
        let settings = remote;
        let keptLocal = false;
        // Without a base for this vault at this version, the vault's settings win, as they always have
        const base = this.base;
        if (
            base &&
            base.vaultId === vaultId &&
            base.version === config.version &&
            config.version === configManager.current.version
        ) {
            const merged = mergeSyncedSettings(
                base.settings,
                toSyncableConfig(configManager.current).settings,
                remote,
                SYNCED_KEYS
            );
            settings = merged.settings;
            keptLocal = merged.keptLocal;
        }
        this.persistBase({ vaultId, version: config.version, settings: pickSynced(remote) });

        // Every site kept, including one added here while out of sync, keeps this browser's local-only flags
        if (settings.siteConfig) restoreLocalSiteFlags(settings.siteConfig, configManager.current?.siteConfig);
        const saved = configManager.setASAP(settings);
        // lastKnownSynced still holds the vault's settings, so the values kept from here are seen as differences
        if (keptLocal) this.sendAfterRefresh(saved);
    }

    // Whether the source reported an open database in the database list we hold. A vault with none can't store our
    // settings: Kee Vault 2 refuses them with an error and Kee Vault 1 reports success but drops them.
    private syncSessionHasOpenDatabase() {
        const databases = kee.store?.state?.KeePassDatabases ?? [];
        return databases.some(db => db.sessionType === this.source);
    }

    public updateToRemoteConfig(settings: Config) {
        if (!this.enabled) return;
        // lastKnownSynced is left alone: nothing is sent, so the vault still has what it had
        if (!this.syncSessionHasOpenDatabase()) return;

        const syncableConfig = toSyncableConfig(settings);

        if (this.isKnownToRemote(syncableConfig)) return;

        const serialisedLatest = JSON.stringify(syncableConfig);
        KeeLog.debug(
            `Config different. latest: ${serialisedLatest} this.lastKnownSynced: ${JSON.stringify(
                this.lastKnownSynced
            )}`
        );

        try {
            const source = this.source;
            const vaultId = this.vaultId;
            const reply = kee.KeePassRPC.updateAddonSettings(syncableConfig.settings, settings.version);
            // Clone so changes via references later can't affect later comparison
            this.lastKnownSynced = JSON.parse(JSON.stringify(syncableConfig));
            this.updateBaseWhenStored(reply, source, vaultId, syncableConfig);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                    e
            );
            throw e;
        }
    }

    // The vault merges what we send into what it has, so once it reports that it stored our settings, so does the base.
    // An error reply (Kee Vault 2 refuses writes while locked) leaves the base alone, so our changes are still seen as
    // made here at the next refresh, and sent again.
    private updateBaseWhenStored(
        reply: Promise<{ resultWrapper?: any }[]> | void,
        source: SessionType,
        vaultId: string | null,
        sent: RemoteConfig
    ) {
        if (!reply || typeof reply.then !== "function" || !vaultId) return;
        reply
            .then(responses => {
                const resultWrapper = responses?.[0]?.resultWrapper;
                if (!resultWrapper || resultWrapper.error) {
                    KeeLog.info("Settings sync: the vault did not store our settings.");
                    return;
                }
                // The reply belongs to a vault we are no longer synced with
                if (this.source !== source || this.vaultId !== vaultId) return;
                const previous = this.base?.vaultId === vaultId ? this.base.settings : {};
                this.persistBase({ vaultId, version: sent.version, settings: { ...previous, ...sent.settings } });
            })
            .catch(e => KeeLog.warn(`Settings sync: the reply to our settings could not be read (${e?.message})`));
    }

    // Whether the remote already has every setting we would send. Its other settings are ignored: Kee Vault merges what
    // we send into what it has, so a setting stored by a different add-on version stays there whatever we send.
    // This must not report a difference that sending cannot remove. Kee Vault 2 saves the vault each time we send and
    // then signals that save, which makes us refresh and compare again.
    private isKnownToRemote(config: RemoteConfig) {
        const remote = this.lastKnownSynced;
        if (!remote || remote.version !== config.version) return false;
        return Object.keys(config.settings).every(key => deepEqual(config.settings[key], remote.settings[key]));
    }

    public reset() {
        this.enabled = false;
        this.lastKnownSynced = null;
        this.source = null;
        this.vaultId = null;
    }

    public resetIfSource(type: SessionType) {
        if (this.source === type) {
            this.reset();
        }
    }

    public currentSource(): SessionType | null {
        return this.source;
    }
}

export const configSyncManager = ConfigSyncManager.getInstance();
