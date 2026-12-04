import { Database } from "../common/model/Database";
import { PasswordProfile } from "../common/model/PasswordProfile";
import { KeeNotification } from "../common/KeeNotification";
import { EntrySummary } from "../common/model/EntrySummary";
import { SaveState } from "../common/SaveState";
import { SaveEntryResult } from "../common/SaveEntryResult";
import type { GeneratorSiteRules } from "../common/passwordRulesProfile";

// This is broadly the list of state that is needed to render UI
// It can be optionally stored in a reactive environment like Vue3/Pinia.
// Changes to the state must be made via methods which can optionally
// distribute those changes to multiple webextension context scopes.
export interface KeeState {
    latestConnectionError: string;
    lastKeePassRPCRefresh: number;
    ActiveKeePassDatabaseIndex: number;
    KeePassDatabases: Database[];
    PasswordProfiles: PasswordProfile[];
    notifications: KeeNotification[];
    connected: boolean;
    connectedWebsocket: boolean;
    // The WebSocket session is the Kee Vault desktop app, not KeePass
    connectedKeeVaultDesktop: boolean;
    currentSearchTerm: string;
    loginsFound: boolean;
    searchResults: EntrySummary[];
    saveState: SaveState;
    generatedPassword: string;
    // Password rules of the active tab's site, when the connected password manager can generate from
    // them. Null otherwise. The generator offers a "Suitable for <host>" entry only when it is set.
    siteRules: GeneratorSiteRules | null;
    saveEntryResult: SaveEntryResult;
    entryUpdateStartedAtTimestamp: number;
}

// Returns a new, independent initial state every time it is called. Stores must start from
// this (never from a shared object) because they mutate their state in place: sharing one
// object would leak live data into every other store and into `defaults`.
export function createDefaultState(): KeeState {
    return {
        latestConnectionError: "",
        lastKeePassRPCRefresh: 0,
        ActiveKeePassDatabaseIndex: -1,
        KeePassDatabases: [],
        PasswordProfiles: [],
        notifications: [],
        connected: false,
        connectedWebsocket: false,
        connectedKeeVaultDesktop: false,
        currentSearchTerm: null,
        loginsFound: false,
        searchResults: null,
        saveState: new SaveState(),
        generatedPassword: "",
        siteRules: null,
        saveEntryResult: {
            result: null,
            receivedAt: new Date(),
            fileName: null,
            uuid: null
        },
        entryUpdateStartedAtTimestamp: 0
    };
}

// A clean template for reference only. It must never be used as a store's live state:
// use createDefaultState() instead.
export const defaults: KeeState = createDefaultState();
