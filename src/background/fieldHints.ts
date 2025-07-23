import { configManager } from "../common/ConfigManager";
import { isHiddenByExpiry } from "../common/expiry";
import type { Entry } from "../common/model/Entry";
import { kee } from "./KF";

// Field ids and names that the entries matching a page's URL use, for pages whose login form has
// no password field. The page only learns the ids and names, never values, titles or uuids.
// Nothing is looked up while KeePass has no database open, because KeePassRPC would prompt to
// unlock. Answers are cached per URL (without fragment) for a short time, and the cache is
// cleared whenever the list of open databases changes.

export const FIELD_HINT_TTL_MS = 60 * 1000;
export const FIELD_HINT_MAX_NAMES = 200;

export interface FieldHintsDeps {
    isUnlocked: () => boolean;
    findLogins: (uri: string) => Promise<Entry[]>;
    // Optional: true when an entry is hidden because it has expired.
    isHidden?: (entry: Entry, nowMs: number) => boolean;
    now?: () => number;
}

interface CacheEntry {
    names: string[];
    expiresAt: number;
}

export class FieldHintsCache {
    private cache = new Map<string, CacheEntry>();

    constructor(private deps: FieldHintsDeps) {}

    async hintsFor(uri: string): Promise<string[]> {
        if (!this.deps.isUnlocked()) return [];

        const key = cacheKey(uri);
        const now = (this.deps.now ?? Date.now)();
        const cached = this.cache.get(key);
        if (cached && cached.expiresAt > now) return cached.names;

        let entries: Entry[];
        try {
            entries = await this.deps.findLogins(uri);
        } catch {
            return [];
        }

        const names = collectNames(entries ?? [], this.deps.isHidden, now);
        this.cache.set(key, { names, expiresAt: now + FIELD_HINT_TTL_MS });
        return names;
    }

    clear() {
        this.cache.clear();
    }
}

function cacheKey(uri: string): string {
    try {
        const url = new URL(uri);
        url.hash = "";
        return url.href;
    } catch {
        return uri.split("#")[0];
    }
}

function collectNames(
    entries: Entry[],
    isHidden: ((entry: Entry, nowMs: number) => boolean) | undefined,
    now: number
): string[] {
    const names = new Set<string>();
    for (const entry of entries) {
        if (isHidden?.(entry, now)) continue;
        for (const field of entry.fields ?? []) {
            for (const locator of field.locators ?? []) {
                if (locator.id) names.add(locator.id);
                if (locator.name) names.add(locator.name);
                if (names.size >= FIELD_HINT_MAX_NAMES) return [...names];
            }
        }
    }
    return [...names];
}

// The singleton used by the background. The callbacks read the Kee singleton only when they run,
// so importing this module does not touch KF.ts during module initialisation.
export const fieldHints = new FieldHintsCache({
    isUnlocked: () => kee.store.state.KeePassDatabases.length > 0,
    findLogins: uri => kee.findLogins(uri, null, null, null, null, null),
    isHidden: (entry, now) => isHiddenByExpiry(entry, configManager.current.expiredEntriesMode, now)
});
