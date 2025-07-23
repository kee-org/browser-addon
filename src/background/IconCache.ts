import type { IconCollectionDto } from "../common/model/KPRPCDTOs";
import type { IconResolver } from "../common/model/Icon";
import { STANDARD_ICONS_BASE64 } from "./StandardIconData";

/*
Background-only cache of KPRPC v2 icon data, used when the client offers
KPRPC_FEATURE_ICON_REFERENCES. The server then sends entry and group icons as { refId } (a custom
icon in that database) or { index } (a standard KeePass icon) instead of repeating the base64 data.
This module resolves them to base64 so the Icon model and every UI keep seeing base64 only.

It holds Maps, which do not survive JSON, so it must never be stored in KeeState or sent to a port.
It imports only types, so it can be unit-tested without the kee singleton.
*/

interface DatabaseIcons {
    databaseIcon: string;
    custom: Map<string, string>;
}

export interface ParsedIconCollection {
    databaseIcon: string;
    custom: Map<string, string>;
    standard: Map<string, string>;
}

// refIds are compared case-insensitively. Indexes are compared as strings, because they may arrive
// as JSON numbers.
const normaliseRefId = (refId: unknown): string => String(refId).trim().toLowerCase();
const normaliseIndex = (index: unknown): string => String(index).trim();

const isPresent = (value: unknown): boolean =>
    value !== undefined && value !== null && value !== "";

// Accepts an Icon-shaped { base64 } object or a plain base64 string. Returns "" for anything else.
function base64Of(value: unknown): string {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
        const base64 = (value as { base64?: unknown }).base64;
        if (typeof base64 === "string") return base64;
    }
    return "";
}

// Reads a custom or standard list. The wire shape is an array of { id, icon } (id is the hex icon
// UUID or the standard index as a string). For tolerance, { refId | index, base64 } items and an
// object keyed by refId or index are also accepted.
function readList(
    raw: unknown,
    keyName: "refId" | "index",
    normalise: (key: unknown) => string
): Map<string, string> {
    const out = new Map<string, string>();
    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            const key = record.id ?? record[keyName];
            const base64 = base64Of(record.icon) || base64Of(item);
            if (isPresent(key) && base64) out.set(normalise(key), base64);
        }
    } else if (raw && typeof raw === "object") {
        for (const [key, value] of Object.entries(raw)) {
            const base64 = base64Of(value);
            if (base64) out.set(normalise(key), base64);
        }
    }
    return out;
}

// Returns null when there is no collection at all (for example AllIcons after the database closed).
export function parseIconCollection(raw: unknown): ParsedIconCollection | null {
    if (!raw || typeof raw !== "object") return null;
    const collection = raw as IconCollectionDto & { custom?: unknown; standard?: unknown };
    return {
        databaseIcon: base64Of(collection.databaseIcon),
        custom: readList(collection.customIcons ?? collection.custom, "refId", normaliseRefId),
        standard: readList(collection.standardIcons ?? collection.standard, "index", normaliseIndex)
    };
}

export class IconCache {
    // Standard icons are the same for every database, so they are stored once. These are the ones
    // the server sent (16x16 PNGs); they are only used for an index that embeddedStandardIcons lacks.
    private standardIcons = new Map<string, string>();

    // The standard KeePass icons bundled with the add-on (index = array position), at a resolution
    // suited to high-DPI screens. They take priority over the server's copies. The parameter is for tests.
    constructor(private embeddedStandardIcons: readonly string[] = STANDARD_ICONS_BASE64) {}

    private standardIcon(index: unknown): string {
        const key = normaliseIndex(index);
        return (/^\d+$/.test(key) ? this.embeddedStandardIcons[Number(key)] : undefined) ?? this.standardIcons.get(key) ?? "";
    }
    private databases = new Map<string, DatabaseIcons>();

    // Replaces everything with the result of one full refresh (AllDatabasesAndIcons). Called on
    // every refresh, so entries for databases that have gone away are dropped. If a file name
    // appears twice, the first collection wins, as it does for duplicate databases.
    rebuild(collections: { dbFileName: string; icons: unknown }[]): void {
        this.standardIcons = new Map<string, string>();
        this.databases = new Map<string, DatabaseIcons>();
        for (const { dbFileName, icons } of collections) {
            if (!dbFileName) continue;
            const parsed = parseIconCollection(icons);
            if (parsed) {
                for (const [index, base64] of parsed.standard) {
                    this.standardIcons.set(index, base64);
                }
            }
            if (!this.databases.has(dbFileName)) {
                this.databases.set(dbFileName, {
                    databaseIcon: parsed?.databaseIcon ?? "",
                    custom: parsed?.custom ?? new Map<string, string>()
                });
            }
        }
    }

    // Adds the custom icons from an AllIcons result. A null result (the database has closed)
    // changes nothing, so the caller's lookups still miss and fall back to "".
    merge(dbFileName: string, icons: unknown): void {
        const parsed = parseIconCollection(icons);
        if (!dbFileName || !parsed) return;
        const entry = this.databases.get(dbFileName) ?? {
            databaseIcon: "",
            custom: new Map<string, string>()
        };
        for (const [refId, base64] of parsed.custom) {
            entry.custom.set(refId, base64);
        }
        if (parsed.databaseIcon) entry.databaseIcon = parsed.databaseIcon;
        this.databases.set(dbFileName, entry);
        for (const [index, base64] of parsed.standard) {
            this.standardIcons.set(index, base64);
        }
    }

    databaseIcon(dbFileName: string): string {
        return this.databases.get(dbFileName)?.databaseIcon ?? "";
    }

    // The resolver for one database. onMiss is called when a refId is not in that database's
    // custom icons, so the caller can refresh with AllIcons and convert again. Standard (index)
    // misses do not call onMiss, because AllIcons does not fill the standard list.
    resolverFor(dbFileName: string, onMiss?: () => void): IconResolver {
        return {
            resolve: (icon): string => {
                if (!icon) return "";
                if (isPresent(icon.refId)) {
                    const custom = this.databases.get(dbFileName)?.custom.get(normaliseRefId(icon.refId));
                    if (custom !== undefined) return custom;
                    onMiss?.();
                    return "";
                }
                if (isPresent(icon.index)) {
                    return this.standardIcon(icon.index);
                }
                return icon.base64 ?? "";
            },
            databaseIcon: (): string => this.databaseIcon(dbFileName)
        };
    }
}

// Runs convert with the cache's resolvers. If convert finds a refId that a database's cache does
// not hold, refresh(dbFileName) is awaited once for that database (for example AllIcons merged into
// the cache), and convert runs again. There is no further retry, so a refId still missing after the
// refresh resolves to "". A failed or null refresh is the caller's concern and must not throw.
export async function convertWithIconRefresh<T>(
    cache: IconCache,
    refresh: (dbFileName: string) => Promise<void>,
    convert: (resolverFor: (dbFileName: string) => IconResolver) => T
): Promise<T> {
    const missingIn = new Set<string>();
    const first = convert(dbFileName =>
        cache.resolverFor(dbFileName, () => {
            missingIn.add(dbFileName);
        })
    );
    if (missingIn.size === 0) return first;

    for (const dbFileName of missingIn) {
        await refresh(dbFileName);
    }
    return convert(dbFileName => cache.resolverFor(dbFileName));
}
