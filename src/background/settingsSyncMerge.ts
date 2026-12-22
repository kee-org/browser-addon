// The three-way merge of synced settings (see ConfigSyncManager). The base is what Kee last knew the vault held. A
// setting changed only here keeps its local value, one changed only in the vault takes the vault's value, and one changed
// on both sides takes the vault's value. siteConfig is merged one site rule at a time instead of as one value.
//
// Every value here came from JSON, so undefined means absent. These are pure functions over JSON values.
import { Config, SiteConfigIndex } from "../common/config";
import { KeeLog } from "../common/Logger";
import { deepEqual } from "../common/utils";

// The value to keep for one setting or site rule. The vault wins a conflict, as it always has; a change on another
// device was made while that device was in sync.
function pick(base: any, local: any, remote: any, label: string) {
    if (deepEqual(local, base)) return remote;
    if (deepEqual(remote, base)) return local;
    if (!deepEqual(local, remote)) {
        // The name only: values may hold URLs
        KeeLog.info(`Settings sync: ${label} was changed both here and in the vault, so the vault's value is used.`);
    }
    return remote;
}

// Merges siteConfig one node at a time. A node is one (lookup key, lookup value), for example hostExact / example.com.
// An absent node is a value like any other, so a site added or deleted on one side only is kept on that side.
export function mergeSiteConfig(
    base: SiteConfigIndex | undefined,
    local: SiteConfigIndex | undefined,
    remote: SiteConfigIndex | undefined
): SiteConfigIndex {
    const merged: SiteConfigIndex = {} as SiteConfigIndex;
    const lookupKeys = new Set([...Object.keys(local ?? {}), ...Object.keys(remote ?? {})]);
    for (const lookupKey of lookupKeys) {
        const b = base?.[lookupKey] ?? {};
        const l = local?.[lookupKey] ?? {};
        const r = remote?.[lookupKey] ?? {};
        const nodes = {};
        for (const name of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) {
            const node = pick(b[name], l[name], r[name], `a site rule (siteConfig ${lookupKey})`);
            if (node !== undefined) nodes[name] = node;
        }
        merged[lookupKey] = nodes;
    }
    return merged;
}

// Merges the vault's settings with the local ones. Returns the settings to apply: every setting the vault holds,
// including those that only another add-on version knows, except where the local value is kept. keptLocal is true when
// the result differs from the vault's for a synced setting, so the merged settings must be sent.
export function mergeSyncedSettings(
    base: Partial<Config>,
    local: Partial<Config>,
    remote: Partial<Config>,
    syncedKeys: string[]
): { settings: Partial<Config>; keptLocal: boolean } {
    const settings: Partial<Config> = { ...remote };
    let keptLocal = false;
    for (const key of syncedKeys) {
        let value: any;
        if (key === "siteConfig") {
            // A vault without siteConfig has nothing to merge, and the local one stays
            value = remote.siteConfig === undefined ? undefined : mergeSiteConfig(base.siteConfig, local.siteConfig, remote.siteConfig);
        } else {
            value = pick(base[key], local[key], remote[key], key);
        }
        // A setting can't be removed: when the result is absent, the local value stays
        if (value === undefined) delete settings[key];
        else settings[key] = value;
        if (!deepEqual(value === undefined ? local[key] : value, remote[key])) keptLocal = true;
    }
    return { settings, keptLocal };
}
