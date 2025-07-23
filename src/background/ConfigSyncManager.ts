import { Config } from "../common/config";
import { configManager } from "../common/ConfigManager";
import { KeeLog } from "../common/Logger";
import { SessionType } from "../common/SessionType";
import { deepEqual } from "../common/utils";
import { kee } from "./KF";

class ConfigSyncManager {
    private static instance: ConfigSyncManager;
    private lastKnownSynced: { settings: Partial<Config>; version: number };
    private enabled = false;
    // The session type that provided the settings we are currently synced with. The event and
    // WebSocket sessions may be connected to different vaults so lastKnownSynced is only
    // meaningful for one source at a time.
    private source: SessionType | null = null;

    private constructor() {
        // private constructor to prevent direct instantiation
      }

      public static getInstance(): ConfigSyncManager {
        if (!ConfigSyncManager.instance) {
          ConfigSyncManager.instance = new ConfigSyncManager();
        }
        return ConfigSyncManager.instance;
      }

    public updateFromRemoteConfig(
        config: { settings: Partial<Config>; version: number },
        source: SessionType
    ) {
        // A different source may be connected to a different vault so anything we
        // cached about the previous one can't be trusted. reset() clears source too.
        if (this.source !== source) {
            this.reset();
            this.source = source;
        }

        // Will be falsy if a user is not logged in to a DB in Kee Vault
        // or an add-on or page update is required
        if (!config || !config.settings || !config.version) {
            return;
        }

        // Kee Vault 2 sends { settings: {}, version: -1 } when it has nothing stored. There is
        // nothing to apply, but syncing is supported so our settings will be sent on their next save.
        if (config.version < 0) {
            this.enabled = true;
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

        configManager.setASAP(config.settings);
    }

    public updateToRemoteConfig(settings: Config) {
        if (!this.enabled) return;

        // Other items will not be synced remotely. This minimises
        // risk when one addon instance is upgraded before another because
        // we may need to perform type checks and/or coercion between stored
        // values and those running in the new add-on version
        const syncableSettings = {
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
            siteConfig: settings.siteConfig,
            autoSubmitNetworkAuthWithSingleMatch: settings.autoSubmitNetworkAuthWithSingleMatch,
            notificationCountGeneric: settings.notificationCountGeneric,
            notificationCountSavePassword: settings.notificationCountSavePassword,
            currentSearchTermTimeout: settings.currentSearchTermTimeout,
            animateWhenOfferingSave: settings.animateWhenOfferingSave,
            manualSubmitOverrideProhibited: !!settings.manualSubmitOverrideProhibited,
            autoFillFieldsWithExistingValue: settings.autoFillFieldsWithExistingValue
        };
        const syncableConfig = {
            settings: syncableSettings,
            version: settings.version
        };

        if (deepEqual(syncableConfig, this.lastKnownSynced)) return;

        const serialisedLatest = JSON.stringify(syncableConfig);
        KeeLog.debug(
            `Config different. latest: ${serialisedLatest} this.lastKnownSynced: ${JSON.stringify(
                this.lastKnownSynced
            )}`
        );

        try {
            kee.KeePassRPC.updateAddonSettings(syncableSettings, settings.version);
            // Clone so changes via references later can't affect later comparison
            this.lastKnownSynced = JSON.parse(JSON.stringify(syncableConfig));
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                    e
            );
            throw e;
        }
    }

    public reset() {
        this.enabled = false;
        this.lastKnownSynced = null;
        this.source = null;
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
