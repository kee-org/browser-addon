import type { ExpiredEntriesMode } from "./expiry";

export type SiteConfigMethod = "Exact" | "Prefix" | "Regex";
export type SiteConfigTarget = "Domain" | "Host" | "Page";
export type SiteConfigNodeType = "Migration" | "User" | "Default" | "Auto";
// Whether Kee may contact a website to look for a change-password page (see background/changePassword.ts).

export class FormMatchConfig {
    form?: {
        names?: string[];
        ids?: string[];
    };
    fields?: {
        names?: string[];
        ids?: string[];
    };
    querySelectors?: string[];
}

export class SiteConfig {
    whiteList?: FormMatchConfig;
    blackList?: FormMatchConfig;
    preventSaveNotification?: boolean;
    listMatchingCaseSensitive?: boolean;
    preferredEntryUuid?: string;
    // Kee does not handle passkey requests on this site (PASSKEYS_PLAN 15.4).
    passkeysDisabled?: boolean;
}

export class SiteConfigNode {
    config: SiteConfig;
    matchWeight: number; // help to decide which config to use when more than one matches current URL
    source: SiteConfigNodeType;
}

export class SiteConfigLookup {
    [key: string]: SiteConfigNode;
}

export class SiteConfigIndex {
    domainRegex?: SiteConfigLookup;
    domainExact?: SiteConfigLookup;
    domainPrefix?: SiteConfigLookup;
    hostRegex?: SiteConfigLookup;
    hostExact?: SiteConfigLookup;
    hostPrefix?: SiteConfigLookup;
    pageRegex?: SiteConfigLookup;
    pageExact?: SiteConfigLookup;
    pagePrefix: SiteConfigLookup;
}

export class Config {
    // What to do with expired entries (see common/expiry.ts). "hide" leaves them out of matching,
    // search and the saved-logins lists.
    expiredEntriesMode: ExpiredEntriesMode;
    // Days before expiry at which an entry is flagged as expiring soon (0 to 365).
    expiryReminderDays: number;
    // Notices snoozed until a time, keyed by "dbFileName|uuid" (see expiryKey). Pruned on save.
    expirySnoozes: Record<string, number>;
    autoFillDialogs: boolean;
    autoFillForms: boolean;
    autoFillFormsWithMultipleMatches: boolean;
    autoSubmitForms: boolean;
    autoSubmitDialogs: boolean;
    autoSubmitMatchedForms: boolean;
    connSLClient: number;
    connSLServerMin: number;
    keePassDBToOpen: string;
    keePassMRUDB: string;
    KeePassRPCWebSocketPort: number;
    KPRPCUsername: string;
    KPRPCStoredKeys: { [key: string]: string };
    lastConnectedToKeePass: string;
    listAllOpenDBs: boolean;
    logLevel: number;
    logMethodConsole: boolean;
    logMethodFile: boolean;
    logSensitiveData: boolean;
    metricsUsageDisabled: boolean;
    metricsUserId: string;
    mruGroup: { [key: string]: string };
    notifyWhenEntryUpdated: boolean;
    notifyWhenLateDiscovery: boolean;
    notifyWhenLoggedOut: boolean;
    overWriteFieldsAutomatically: boolean; // deprecated
    rememberMRUDB: boolean;
    rememberMRUGroup: boolean;
    saveFavicons: boolean;
    searchAllOpenDBs: boolean;
    // Per device: never synced with Kee Vault
    alwaysOpenFloatingPopup: boolean;
    siteConfig: SiteConfigIndex;
    config: { url: string; config: Record<string, unknown> }[];
    tutorialProgress: string;
    version: number; // default is incremented when changes are introduced that require data migration
    triggerChangeInputEventAfterFill: boolean;
    autoSubmitNetworkAuthWithSingleMatch: boolean;
    // Offer to unlock the database, or to type and save a login, for the page's own network auth requests.
    networkAuthOfferUnlockAndSave: boolean;
    portConnectionDelay: number; // deprecated
    notificationCountGeneric: number;
    notificationCountSavePassword: number;
    currentSearchTermTimeout: number;
    notifyPasswordAvailableForPaste: boolean;
    animateWhenOfferingSave: boolean;
    keeVaultLaunchMessageDismissed: boolean;
    keeVaultLaunchStart: number;
    keeVaultLaunchEnd: number;
    manualSubmitOverrideProhibited: boolean;
    theme: string;
    hideConfirmationAfterSave: boolean;
    mustShowReleaseNotesAtStartup: boolean;
    autoFillFieldsWithExistingValue: boolean;
    // Carry the chosen account from one step of a multi-step sign-in to the next.
    rememberSignInFlow: boolean;
    // Record which sign-in step each field belongs to when a new entry is saved.
    writeSignInSteps: boolean;
    // Show the Kee icon in matched input fields. Read as "!== false": configs saved before it existed lack it.
    showFieldIcons: boolean;
    // Use Kee for passkeys (WebAuthn). Off by default; a local decision, never synced (PASSKEYS_PLAN 15.4).
    passkeysEnabled: boolean;
    // Let a site's conditional create add a passkey to the entry Kee just filled, without asking (F4). Off by default;
    // a local decision, never synced (PASSKEYS_V2 4.4). Needs passkeysEnabled and rememberSignInFlow.
    passkeysAutoUpgrade: boolean;
}
