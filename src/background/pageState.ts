import * as types from "../store/mutation-types";
import { createDefaultState, type KeeState } from "../store/KeeState";
import { Mutation } from "../store/Mutation";
import type { Database } from "../common/model/Database";

// Page content scripts run in the web page's renderer process, so they only receive the
// KeeState fields and mutations they actually use. Everything else (saved/edited entries,
// generated passwords, search results, notifications, the full group/entry tree) stays in
// the background and is sent only to Kee's own extension-origin contexts.
//
// The guard test in src/tests/pageState.test.ts scans src/page/** and fails if the page code
// reads a KeeState field that is not listed here. Add fields deliberately.

// Top-level KeeState fields read by code in src/page/**.
export const PAGE_STATE_FIELDS: readonly (keyof KeeState)[] = [
    "connected",
    "ActiveKeePassDatabaseIndex",
    "KeePassDatabases",
    "entryUpdateStartedAtTimestamp"
];

// Per-database fields read by code in src/page/** (formFilling.ts, page.ts tutorial integration).
export const PAGE_DATABASE_FIELDS: readonly (keyof Database)[] = [
    "fileName",
    "sessionType",
    "sessionFeatures"
];

// Mutation types that are sent to page ports. Every other mutation type is never sent to them.
export const PAGE_MUTATION_TYPES: readonly string[] = [
    types.updateActiveKeePassDatabaseIndex,
    types.updateConnected,
    types.updateEntryUpdateStartedAtTimestamp,
    types.updateKeePassDatabases
];

export function pageDatabasesOf(databases: Database[]): Database[] {
    return databases.map(db => {
        const page: Record<string, unknown> = {};
        for (const field of PAGE_DATABASE_FIELDS) {
            page[field] = db[field];
        }
        return page as unknown as Database;
    });
}

// Builds a new state object. Never reuse or mutate the shared defaults or the live state.
export function pageStateOf(state: KeeState): KeeState {
    const page = createDefaultState();
    page.connected = state.connected;
    page.ActiveKeePassDatabaseIndex = state.ActiveKeePassDatabaseIndex;
    page.KeePassDatabases = pageDatabasesOf(state.KeePassDatabases);
    page.entryUpdateStartedAtTimestamp = state.entryUpdateStartedAtTimestamp;
    return page;
}

// Returns the mutation to send to page ports, or null if page ports must not receive it.
export function pageMutationOf(mutation: Mutation): Mutation | null {
    if (mutation.type === types.updateKeePassDatabases) {
        return new Mutation(mutation.type, pageDatabasesOf(mutation.payload));
    }
    if (PAGE_MUTATION_TYPES.includes(mutation.type)) {
        return mutation;
    }
    return null;
}
