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
        // What is really sent: JSON has no undefined, so a setting without a value is left out. Comparing anything else
        // with lastKnownSynced (which came from JSON) finds a difference that sending can never remove.
        const syncableConfig: { settings: Partial<Config>; version: number } = JSON.parse(
            JSON.stringify({ settings: syncableSettings, version: settings.version })
        );

        if (this.isKnownToRemote(syncableConfig)) return;

        const serialisedLatest = JSON.stringify(syncableConfig);
        KeeLog.debug(
            `Config different. latest: ${serialisedLatest} this.lastKnownSynced: ${JSON.stringify(
                this.lastKnownSynced
            )}`
        );

        try {
            kee.KeePassRPC.updateAddonSettings(syncableConfig.settings, settings.version);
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

    // Whether the remote already has every setting we would send. Its other settings are ignored: Kee Vault merges what
    // we send into what it has, so a setting stored by a different add-on version stays there whatever we send.
    // This must not report a difference that sending cannot remove. Kee Vault 2 saves the vault each time we send and
    // then signals that save, which makes us refresh and compare again.
    private isKnownToRemote(config: { settings: Partial<Config>; version: number }) {
        const remote = this.lastKnownSynced;
        if (!remote || remote.version !== config.version) return false;
        return Object.keys(config.settings).every(key => deepEqual(config.settings[key], remote.settings[key]));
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
