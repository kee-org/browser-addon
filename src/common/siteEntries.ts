import { EntrySummary } from "./model/EntrySummary";
import { Database } from "./model/Database";
import { Group } from "./model/Group";
import { parseWebUrl, siteKey } from "./sameSite";

// Lists the saved entries that belong to the site a tab is showing, using only the entry
// summaries already held in state (no KeePassRPC call). Used for display only, never for
// auto-fill.

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;

// Ranks. A higher rank is listed first. 0 is used for entries that are only listed because they
// are https while the tab is http: they are shown, but after everything else.
const RANK_SITE = 2; // same registrable domain (or same IP / localhost) but a different host
const RANK_HOST = 3; // same host
const RANK_HOST_PATH = 4; // same host and an entry path that is a prefix of the tab's path
const RANK_LAST = 0;

// Entry URLs are often stored without a scheme (for example "example.com/login"), which
// KeePass users commonly expect to mean https. Non-web schemes (androidapp://, cmd://) and
// malformed values are rejected.
function parseEntryUrl(raw: unknown): URL | null {
    if (typeof raw !== "string") return null;
    const s = raw.trim();
    if (!s) return null;
    return parseWebUrl(SCHEME_PREFIX.test(s) ? s : "https://" + s);
}

// Path without trailing slashes. "/" and "" both become "".
function normalisedPath(url: URL): string {
    return url.pathname.replace(/\/+$/, "");
}

// Whether the entry path is a whole-segment prefix of the tab path. Root paths never count.
function isPathPrefix(entryPath: string, tabPath: string): boolean {
    if (!entryPath) return false;
    return tabPath === entryPath || tabPath.startsWith(entryPath + "/");
}

// Rank of one entry URL against the tab, or 0 when it is not the same site.
function rankForUrl(entryUrl: URL, tab: URL, tabSite: string): number {
    if (entryUrl.hostname === tab.hostname) {
        return isPathPrefix(normalisedPath(entryUrl), normalisedPath(tab))
            ? RANK_HOST_PATH
            : RANK_HOST;
    }
    if (siteKey(entryUrl.href) === tabSite) return RANK_SITE;
    return 0;
}

// Every summary in a group tree, depth first.
function collectSummaries(group: Group, out: EntrySummary[]): EntrySummary[] {
    for (const entry of group?.entrySummaries ?? []) {
        if (entry && typeof entry === "object") out.push(entry);
    }
    for (const child of group?.groups ?? []) {
        collectSummaries(child, out);
    }
    return out;
}

interface RankedEntry {
    entry: EntrySummary;
    rank: number;
}

// Returns the entries whose URLs are on the same site as tabUrl, best matches first, with at
// most `max` results. Entries are never modified. Returns [] for non-http(s) tab URLs.
export function siteEntriesFor(
    tabUrl: string | null | undefined,
    databases: Database[] | null | undefined,
    max: number = 30
): EntrySummary[] {
    const tab = parseWebUrl(tabUrl);
    if (!tab || !Array.isArray(databases) || !(max > 0)) return [];
    const tabSite = siteKey(tab.href);
    const tabIsHttp = tab.protocol === "http:";

    const ranked: RankedEntry[] = [];
    for (const db of databases) {
        if (!db) continue;
        for (const entry of collectSummaries(db.root, [])) {
            const urls = (entry.uRLs ?? []).map(parseEntryUrl).filter(u => u !== null);
            if (urls.length === 0) continue;

            let rank = 0;
            for (const url of urls) {
                rank = Math.max(rank, rankForUrl(url, tab, tabSite));
            }
            if (rank === 0) continue;

            if (tabIsHttp && urls.every(url => url.protocol === "https:")) {
                rank = RANK_LAST;
            }
            ranked.push({ entry, rank });
        }
    }

    ranked.sort((a, b) => {
        if (a.rank !== b.rank) return b.rank - a.rank;
        const titleA = (a.entry.title || "").toLowerCase();
        const titleB = (b.entry.title || "").toLowerCase();
        if (titleA !== titleB) return titleA < titleB ? -1 : 1;
        const uuidA = a.entry.uuid || "";
        const uuidB = b.entry.uuid || "";
        return uuidA < uuidB ? -1 : uuidA > uuidB ? 1 : 0;
    });

    return ranked.slice(0, max).map(r => r.entry);
}
