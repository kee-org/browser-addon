import { describe, expect, it } from "vitest";
import { IconCache } from "../../background/IconCache";
import { Database } from "../../common/model/Database";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { Entry } from "../../common/model/Entry";
import { Icon } from "../../common/model/Icon";
import { DatabaseAndIconsDto2, EntryDto2 } from "../../common/model/KPRPCDTOs";
import { SessionType } from "../../common/model/SessionType";
import allDatabasesAndIconsJson from "./fixtures/allDatabasesAndIcons-v2.json";
import findEntriesJson from "./fixtures/findEntries-v2-icon-refs.json";

// AllDatabasesAndIcons(false) returns { database, icons } per open database. The icons are
// resolved by the background, so the converters only ever see base64 (see IconCache).
const dbsAndIcons = allDatabasesAndIconsJson as unknown as DatabaseAndIconsDto2[];
const findEntries = findEntriesJson as unknown as EntryDto2[];
const SESSION_FEATURES = ["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_ICON_REFERENCES"];

// Mirrors what jsonrpcClient does on a full refresh: rebuild the cache first, then convert.
function cacheFromRefresh(): IconCache {
    const cache = new IconCache([]);
    cache.rebuild(dbsAndIcons.map(d => ({ dbFileName: d.database.fileName, icons: d.icons })));
    return cache;
}

describe("Database.fromKPRPCDatabaseDTO2 with icon references", () => {
    it("takes the database icon from the cache and resolves group and entry icons", () => {
        const cache = cacheFromRefresh();
        const { database } = dbsAndIcons[0];
        const db = Database.fromKPRPCDatabaseDTO2(
            database,
            SessionType.Websocket,
            SESSION_FEATURES,
            cache.resolverFor(database.fileName)
        );
        expect(db.icon.iconImageData).toBe("PERSONAL-DB-ICON");
        expect(db.root.icon.iconImageData).toBe("STANDARD-49");
        expect(db.root.entrySummaries[0].icon.iconImageData).toBe("PERSONAL-CUSTOM-AB12");
    });

    it("without a resolver leaves a null database icon empty, as before", () => {
        const db = Database.fromKPRPCDatabaseDTO2(
            dbsAndIcons[0].database,
            SessionType.Websocket,
            SESSION_FEATURES
        );
        expect(db.icon.iconImageData).toBe("");
        expect(db.root.icon.iconImageData).toBe("");
        expect(db.root.entrySummaries[0].icon.iconImageData).toBe("");
    });
});

describe("DatabaseSummary.fromKPRPCDatabaseSummaryDTO2 with icon references", () => {
    it("uses the resolver's database icon when the summary has no icon member", () => {
        const cache = cacheFromRefresh();
        const summary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
            findEntries[0].db,
            cache.resolverFor("personal.kdbx")
        );
        expect(summary.icon.iconImageData).toBe("PERSONAL-DB-ICON");
    });
});

describe("Entry.fromKPRPCFindResultDTO2 with icon references", () => {
    it("resolves entry and database icons against the entry's own database", () => {
        const cache = cacheFromRefresh();
        const resolverFor = (name: string) => cache.resolverFor(name);

        const personal = Entry.fromKPRPCFindResultDTO2(findEntries[0], findEntries[0].db, resolverFor);
        expect(personal.icon.iconImageData).toBe("PERSONAL-CUSTOM-AB12");
        expect(personal.database.icon.iconImageData).toBe("PERSONAL-DB-ICON");
        expect(personal.database.fileName).toBe("personal.kdbx");
    });

    it("resolves an index icon to the standard icon", () => {
        const cache = cacheFromRefresh();
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[1], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(work.icon.iconImageData).toBe("STANDARD-49");
        expect(work.database.fileName).toBe("work.kdbx");
        expect(work.database.icon.iconImageData).toBe("");
    });

    it("writes a standard icon back as its index, not as the bundled image's base64", () => {
        const cache = cacheFromRefresh();
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[1], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(Entry.toKPRPCEntryDTO2(work).icon).toEqual({ index: "49" });
    });

    it("writes a custom icon back as its refId, not as the image's base64", () => {
        const cache = cacheFromRefresh();
        const personal = Entry.fromKPRPCFindResultDTO2(findEntries[0], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(personal.icon.refId).toBe("AB12");
        expect(Entry.toKPRPCEntryDTO2(personal).icon).toEqual({ refId: "AB12" });
    });

    it("writes an icon with only base64 (no index or refId) as base64", () => {
        const dto = Entry.toKPRPCEntryDTO2(
            new Entry({ URLs: ["https://login.example.com/"], icon: { version: 1, iconImageData: "INLINE" } })
        );
        expect(dto.icon).toEqual({ base64: "INLINE" });
    });

    it("does not set refId when the referenced image could not be resolved", () => {
        const icon = Icon.fromDto2({ refId: "NOPE" }, { resolve: () => "", databaseIcon: () => "" });
        expect(icon.iconImageData).toBe("");
        expect(icon.refId).toBeUndefined();
        const dto = Entry.toKPRPCEntryDTO2(new Entry({ URLs: ["https://login.example.com/"], icon }));
        expect(dto.icon).toBeUndefined();
    });

    it("reports a refId miss against the entry's own database, not the first result's", () => {
        const cache = cacheFromRefresh();
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[2], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(work.icon.iconImageData).toBe("");
        // The refId is not in the work cache, so the caller would refresh and retry. Here we check
        // that the miss is reported against work.kdbx.
        const misses: string[] = [];
        const resolverFor = (name: string) => cache.resolverFor(name, () => misses.push(name));
        Entry.fromKPRPCFindResultDTO2(findEntries[2], findEntries[0].db, resolverFor);
        expect(misses).toEqual(["work.kdbx"]);
    });

    it("fills the refId icon after the caller merges an AllIcons result", () => {
        const cache = cacheFromRefresh();
        cache.merge("work.kdbx", { custom: [{ refId: "EF56", base64: "WORK-EF56" }] });
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[2], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(work.icon.iconImageData).toBe("WORK-EF56");
    });

    it("keeps a null AllIcons result as a miss for that database", () => {
        const cache = cacheFromRefresh();
        cache.merge("work.kdbx", null);
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[2], findEntries[0].db, name =>
            cache.resolverFor(name)
        );
        expect(work.icon.iconImageData).toBe("");
    });

    it("without a resolver gives the same result as before icon references", () => {
        const personal = Entry.fromKPRPCFindResultDTO2(findEntries[0], findEntries[0].db);
        const work = Entry.fromKPRPCFindResultDTO2(findEntries[1], findEntries[0].db);
        expect(personal.icon.iconImageData).toBe("");
        expect(personal.database.icon.iconImageData).toBe("");
        expect(work.icon.iconImageData).toBe("");
        expect(personal.database.fileName).toBe("personal.kdbx");
        expect(work.database.fileName).toBe("work.kdbx");
    });
});

describe("Entry.fromKPRPCEntryDTO2 with icon references", () => {
    it("passes an inline base64 entry icon through when a resolver is supplied", () => {
        const cache = cacheFromRefresh();
        const inline = { ...findEntries[1], icon: { base64: "INLINE-ENTRY" } };
        const db = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
            findEntries[1].db,
            cache.resolverFor("work.kdbx")
        );
        const entry = Entry.fromKPRPCEntryDTO2(
            inline as unknown as EntryDto2,
            db,
            cache.resolverFor("work.kdbx")
        );
        expect(entry.icon.iconImageData).toBe("INLINE-ENTRY");
    });
});
