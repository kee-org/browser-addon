import type { Database } from "../common/model/Database";
import type { EntrySummary } from "../common/model/EntrySummary";
import { siteEntriesFor } from "../common/siteEntries";
import { ExpiredEntriesMode, isHiddenByExpiry } from "../common/expiry";

export interface SiteEntriesSectionInput {
    // "hide" leaves expired entries out of the section. Defaults to "remind".
    expiredEntriesMode?: ExpiredEntriesMode;
    connected: boolean;
    // True when a content script reported matches for a detected login form. The matched list
    // is then shown instead, so this section stays hidden.
    loginsFound: boolean;
    // When set, only entries matching every word of the term are listed.
    currentSearchTerm: string | null | undefined;
    // True while the save or save-where view is shown instead of the search panel.
    saveViewVisible: boolean;
    tabUrl: string | null | undefined;
    databases: Database[];
}

// True when every whitespace-separated word of the search term appears (case-insensitively) in
// the entry's title, username, URLs or group path. An empty term matches everything.
export function matchesSearchTerm(entry: EntrySummary, searchTerm: string): boolean {
    const words = (searchTerm ?? "").toLowerCase().split(/\s+/).filter(w => w.length > 0);
    if (words.length === 0) return true;
    const haystack = [entry.title, entry.usernameValue, entry.url, entry.path, ...(entry.uRLs ?? [])]
        .filter(s => typeof s === "string")
        .join("\n")
        .toLowerCase();
    return words.every(w => haystack.includes(w));
}

// The entries for the "Possible matches for this site" section. An empty list means the section
// is not shown.
export function siteEntriesSectionEntries(input: SiteEntriesSectionInput): EntrySummary[] {
    if (!input.connected) return [];
    if (input.loginsFound) return [];
    if (input.saveViewVisible) return [];
    const now = Date.now();
    return siteEntriesFor(input.tabUrl, input.databases).filter(
        e =>
            !isHiddenByExpiry(e, input.expiredEntriesMode, now) &&
            matchesSearchTerm(e, input.currentSearchTerm)
    );
}
