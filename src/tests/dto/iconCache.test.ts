import { describe, expect, it } from "vitest";
import { IconCache, convertWithIconRefresh, parseIconCollection } from "../../background/IconCache";
import { Icon } from "../../common/model/Icon";
import type { Icon as IconDto } from "../../common/model/KPRPCDTOs";
import type { IconResolver } from "../../common/model/Icon";

// Icon collections as the client assumes they arrive (see IconCollectionDto in KPRPCDTOs.ts).
const personalIcons = {
    databaseIcon: { base64: "PERSONAL-DB" },
    custom: [{ refId: "AB12", base64: "PERSONAL-AB12" }],
    standard: [
        { index: "0", base64: "STANDARD-0" },
        { index: "49", base64: "STANDARD-49" }
    ]
};
const workIcons = {
    databaseIcon: null,
    custom: [{ refId: "CD34", base64: "WORK-CD34" }],
    standard: []
};

// No embedded icons, so these tests exercise the icons that the server sent.
function cacheWithPersonalAndWork(): IconCache {
    const cache = new IconCache([]);
    cache.rebuild([
        { dbFileName: "personal.kdbx", icons: personalIcons },
        { dbFileName: "work.kdbx", icons: workIcons }
    ]);
    return cache;
}

describe("IconCache resolver", () => {
    it("resolves a refId to the custom icon of its own database", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("personal.kdbx");
        expect(resolver.resolve({ refId: "AB12" })).toBe("PERSONAL-AB12");
    });

    it("matches refIds case-insensitively", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("personal.kdbx");
        expect(resolver.resolve({ refId: "ab12" })).toBe("PERSONAL-AB12");
    });

    it("does not resolve a refId that belongs to another database", () => {
        const onMiss = () => undefined;
        const resolver = cacheWithPersonalAndWork().resolverFor("personal.kdbx", onMiss);
        expect(resolver.resolve({ refId: "CD34" })).toBe("");
    });

    it("resolves an index to the standard icon", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("work.kdbx");
        expect(resolver.resolve({ index: "49" })).toBe("STANDARD-49");
    });

    it("prefers the embedded standard icon over the server's, and falls back to the server's", () => {
        const cache = new IconCache(["EMBEDDED-0"]);
        cache.rebuild([{ dbFileName: "personal.kdbx", icons: personalIcons }]);
        const resolver = cache.resolverFor("personal.kdbx");
        expect(resolver.resolve({ index: "0" })).toBe("EMBEDDED-0");
        expect(resolver.resolve({ index: 0 as unknown as string })).toBe("EMBEDDED-0");
        expect(resolver.resolve({ index: "49" })).toBe("STANDARD-49");
    });

    it("resolves every standard index from the bundled icons without any server icons", () => {
        const resolver = new IconCache().resolverFor("none.kdbx");
        for (let i = 0; i <= 68; i++) {
            // PNG signature, base64 encoded
            expect(resolver.resolve({ index: String(i) }).startsWith("iVBORw0KGgo")).toBe(true);
        }
        expect(resolver.resolve({ index: "69" })).toBe("");
    });

    it("treats a numeric index the same as a string index", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("work.kdbx");
        expect(resolver.resolve({ index: 49 as unknown as string })).toBe("STANDARD-49");
    });

    it("passes inline base64 through unchanged", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("work.kdbx");
        expect(resolver.resolve({ base64: "INLINE" })).toBe("INLINE");
    });

    it("returns an empty string for a missing icon member", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("work.kdbx");
        expect(resolver.resolve(undefined)).toBe("");
        expect(resolver.resolve({})).toBe("");
    });

    it("reports a refId miss through onMiss and returns an empty string", () => {
        const misses: string[] = [];
        const resolver = new IconCache([]).resolverFor("personal.kdbx", () => misses.push("miss"));
        expect(resolver.resolve({ refId: "AB12" })).toBe("");
        expect(misses).toEqual(["miss"]);
    });

    it("does not report an index miss through onMiss", () => {
        let misses = 0;
        const resolver = new IconCache([]).resolverFor("personal.kdbx", () => misses++);
        expect(resolver.resolve({ index: "7" })).toBe("");
        expect(misses).toBe(0);
    });

    it("returns the database icon for the resolver's database", () => {
        const cache = cacheWithPersonalAndWork();
        expect(cache.resolverFor("personal.kdbx").databaseIcon()).toBe("PERSONAL-DB");
        expect(cache.resolverFor("work.kdbx").databaseIcon()).toBe("");
        expect(cache.resolverFor("unknown.kdbx").databaseIcon()).toBe("");
    });
});

describe("IconCache.rebuild", () => {
    it("replaces the previous data on every refresh", () => {
        const cache = cacheWithPersonalAndWork();
        cache.rebuild([{ dbFileName: "personal.kdbx", icons: { custom: [{ refId: "NEW1", base64: "NEW" }] } }]);

        const personal = cache.resolverFor("personal.kdbx");
        expect(personal.resolve({ refId: "NEW1" })).toBe("NEW");
        expect(personal.resolve({ refId: "AB12" })).toBe("");
        expect(personal.databaseIcon()).toBe("");
        // The standard icons are rebuilt too, so the old ones are gone.
        expect(personal.resolve({ index: "49" })).toBe("");
        // The work database has closed, so its data is gone.
        expect(cache.resolverFor("work.kdbx").resolve({ refId: "CD34" })).toBe("");
    });

    it("keeps the first collection when a file name appears twice", () => {
        const cache = new IconCache([]);
        cache.rebuild([
            { dbFileName: "personal.kdbx", icons: personalIcons },
            { dbFileName: "personal.kdbx", icons: workIcons }
        ]);
        const personal = cache.resolverFor("personal.kdbx");
        expect(personal.resolve({ refId: "AB12" })).toBe("PERSONAL-AB12");
        expect(personal.resolve({ refId: "CD34" })).toBe("");
    });

    it("records an empty database when its collection is missing, so later refreshes can fill it", () => {
        const misses: string[] = [];
        const cache = new IconCache([]);
        cache.rebuild([{ dbFileName: "personal.kdbx", icons: null }]);
        expect(cache.resolverFor("personal.kdbx", () => misses.push("x")).resolve({ refId: "AB12" })).toBe("");
        expect(misses).toEqual(["x"]);
    });
});

describe("IconCache.merge", () => {
    it("adds custom icons from an AllIcons result and keeps the existing ones", () => {
        const cache = cacheWithPersonalAndWork();
        cache.merge("personal.kdbx", { custom: [{ refId: "EF56", base64: "PERSONAL-EF56" }] });
        const personal = cache.resolverFor("personal.kdbx");
        expect(personal.resolve({ refId: "EF56" })).toBe("PERSONAL-EF56");
        expect(personal.resolve({ refId: "AB12" })).toBe("PERSONAL-AB12");
    });

    it("overwrites a custom icon when the same refId arrives again", () => {
        const cache = cacheWithPersonalAndWork();
        cache.merge("personal.kdbx", { custom: [{ refId: "AB12", base64: "UPDATED" }] });
        expect(cache.resolverFor("personal.kdbx").resolve({ refId: "AB12" })).toBe("UPDATED");
    });

    it("changes nothing for a null result (the database has closed)", () => {
        const cache = cacheWithPersonalAndWork();
        cache.merge("personal.kdbx", null);
        cache.merge("closed.kdbx", null);
        expect(cache.resolverFor("personal.kdbx").resolve({ refId: "AB12" })).toBe("PERSONAL-AB12");
        expect(cache.resolverFor("closed.kdbx").resolve({ refId: "AB12" })).toBe("");
    });

    it("creates the entry for a database that was not in the cache", () => {
        const cache = new IconCache([]);
        cache.merge("new.kdbx", { databaseIcon: { base64: "NEW-DB" }, custom: [{ refId: "R1", base64: "R1-ICON" }] });
        const resolver = cache.resolverFor("new.kdbx");
        expect(resolver.resolve({ refId: "R1" })).toBe("R1-ICON");
        expect(resolver.databaseIcon()).toBe("NEW-DB");
    });

    it("keeps the existing database icon when the merged result has none", () => {
        const cache = cacheWithPersonalAndWork();
        cache.merge("personal.kdbx", { databaseIcon: null, custom: [] });
        expect(cache.resolverFor("personal.kdbx").databaseIcon()).toBe("PERSONAL-DB");
    });
});

describe("parseIconCollection", () => {
    it("returns null when there is no collection", () => {
        expect(parseIconCollection(null)).toBeNull();
        expect(parseIconCollection(undefined)).toBeNull();
        expect(parseIconCollection("nope")).toBeNull();
    });

    it("accepts a plain base64 string as the database icon", () => {
        expect(parseIconCollection({ databaseIcon: "PLAIN" })?.databaseIcon).toBe("PLAIN");
    });

    it("accepts custom and standard icons keyed by refId and index", () => {
        const parsed = parseIconCollection({
            custom: { EF56: { base64: "KEYED-EF56" }, "gh78": "KEYED-GH78" },
            standard: { "3": { base64: "KEYED-3" } }
        });
        expect(parsed?.custom.get("ef56")).toBe("KEYED-EF56");
        expect(parsed?.custom.get("gh78")).toBe("KEYED-GH78");
        expect(parsed?.standard.get("3")).toBe("KEYED-3");
    });

    it("skips list items without a key or without base64", () => {
        const parsed = parseIconCollection({
            custom: [{ base64: "NO-KEY" }, { refId: "NO-DATA" }, { refId: "OK", base64: "DATA" }],
            standard: [null, { index: "1", base64: "" }]
        });
        expect([...parsed.custom.keys()]).toEqual(["ok"]);
        expect(parsed.standard.size).toBe(0);
    });
});

describe("Icon.fromDto2 with a resolver", () => {
    it("uses the resolver for every member", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("personal.kdbx");
        expect(Icon.fromDto2({ refId: "AB12" }, resolver).iconImageData).toBe("PERSONAL-AB12");
        expect(Icon.fromDto2({ index: "49" }, resolver).iconImageData).toBe("STANDARD-49");
        expect(Icon.fromDto2({ base64: "INLINE" }, resolver).iconImageData).toBe("INLINE");
        expect(Icon.fromDto2(undefined, resolver).iconImageData).toBe("");
    });

    it("uses the database icon when the database has no icon member", () => {
        const resolver = cacheWithPersonalAndWork().resolverFor("personal.kdbx");
        expect(Icon.fromDatabaseDto2(null as unknown as IconDto, resolver).iconImageData).toBe("PERSONAL-DB");
        expect(Icon.fromDatabaseDto2({ base64: "INLINE-DB" }, resolver).iconImageData).toBe("INLINE-DB");
    });

    it("without a resolver reads only base64, as before", () => {
        expect(Icon.fromDto2({ refId: "AB12" }).iconImageData).toBe("");
        expect(Icon.fromDto2({ index: "49" }).iconImageData).toBe("");
        expect(Icon.fromDto2({ base64: "INLINE" }).iconImageData).toBe("INLINE");
        expect(Icon.fromDto2(undefined).iconImageData).toBe("");
        expect(Icon.fromDatabaseDto2(null as unknown as IconDto).iconImageData).toBe("");
    });
});

describe("convertWithIconRefresh", () => {
    // Stands in for Entry conversion: resolves one refId in each named database.
    const resolveRefIds = (refs: [string, string][]) => (resolverFor: (name: string) => IconResolver) =>
        refs.map(([db, refId]) => resolverFor(db).resolve({ refId }));

    it("converts once and does not refresh when nothing is missing", async () => {
        const cache = cacheWithPersonalAndWork();
        const refreshed: string[] = [];
        let converts = 0;
        const result = await convertWithIconRefresh(
            cache,
            async db => { refreshed.push(db); },
            resolver => { converts++; return resolveRefIds([["personal.kdbx", "AB12"]])(resolver); }
        );
        expect(result).toEqual(["PERSONAL-AB12"]);
        expect(converts).toBe(1);
        expect(refreshed).toEqual([]);
    });

    it("refreshes a missing database once and converts again with the merged icon", async () => {
        const cache = cacheWithPersonalAndWork();
        const refreshed: string[] = [];
        let converts = 0;
        const result = await convertWithIconRefresh(
            cache,
            async db => {
                refreshed.push(db);
                cache.merge(db, { custom: [{ refId: "EF56", base64: "WORK-EF56" }] });
            },
            resolver => { converts++; return resolveRefIds([["work.kdbx", "EF56"]])(resolver); }
        );
        expect(result).toEqual(["WORK-EF56"]);
        expect(converts).toBe(2);
        expect(refreshed).toEqual(["work.kdbx"]);
    });

    it("gives an empty icon after a null refresh, with exactly one retry", async () => {
        const cache = cacheWithPersonalAndWork();
        let refreshes = 0;
        let converts = 0;
        const result = await convertWithIconRefresh(
            cache,
            async db => { refreshes++; cache.merge(db, null); },
            resolver => { converts++; return resolveRefIds([["work.kdbx", "EF56"]])(resolver); }
        );
        expect(result).toEqual([""]);
        expect(refreshes).toBe(1);
        expect(converts).toBe(2);
    });

    it("refreshes each missing database once, even when several entries miss in it", async () => {
        const cache = cacheWithPersonalAndWork();
        const refreshed: string[] = [];
        const result = await convertWithIconRefresh(
            cache,
            async db => { refreshed.push(db); },
            resolver => resolveRefIds([
                ["work.kdbx", "EF56"],
                ["work.kdbx", "GH78"],
                ["personal.kdbx", "IJ90"]
            ])(resolver)
        );
        expect(result).toEqual(["", "", ""]);
        expect(refreshed.sort()).toEqual(["personal.kdbx", "work.kdbx"]);
    });

    it("propagates a refresh that throws, so the caller can decide what to do", async () => {
        const cache = cacheWithPersonalAndWork();
        await expect(
            convertWithIconRefresh(
                cache,
                async () => { throw new Error("boom"); },
                resolver => resolveRefIds([["work.kdbx", "EF56"]])(resolver)
            )
        ).rejects.toThrow("boom");
    });
});

describe("parseIconCollection with the C# server's shape", () => {
    it("reads customIcons and standardIcons as { id, icon } lists", () => {
        const parsed = parseIconCollection({
            databaseFilename: "personal.kdbx",
            databaseIcon: "",
            customIcons: [{ id: "AB12CD", icon: "CUSTOM" }],
            standardIcons: [{ id: "49", icon: "STANDARD-49" }]
        });
        expect(parsed.databaseIcon).toBe("");
        expect(parsed.custom.get("ab12cd")).toBe("CUSTOM");
        expect(parsed.standard.get("49")).toBe("STANDARD-49");
    });
});

describe("standard icon write-back", () => {
    it("keeps the index of a resolved standard icon and drops it for custom and inline icons", () => {
        const resolver = new IconCache().resolverFor("none.kdbx");
        expect(Icon.fromDto2({ index: "5" }, resolver).index).toBe("5");
        expect(Icon.fromDto2({ index: 5 as unknown as string }, resolver).index).toBe("5");
        expect(Icon.fromDto2({ base64: "INLINE" }, resolver).index).toBeUndefined();
        // An index that does not resolve to an image is not kept
        expect(Icon.fromDto2({ index: "999" }, resolver).index).toBeUndefined();
    });
});
