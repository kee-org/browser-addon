// F5: the passkey summary of a v2 entry (Entry.passkey, EntrySummary.passkey). It is passthrough data: read
// from the server, shown in the popup, searched by its site, and never written back or sent to a page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Database } from "../common/model/Database";
import { Entry, type EntryPasskey } from "../common/model/Entry";
import { EntrySummary } from "../common/model/EntrySummary";
import { Group } from "../common/model/Group";
import { EntryDto2, LightEntryDto2 } from "../common/model/KPRPCDTOs";
import { DatabaseSummary } from "../common/model/DatabaseSummary";
import { SearcherAll } from "../common/SearcherAll";
import { PASSKEY_RPID_WEIGHT } from "../common/SearchUtils";
import { withoutPasskeySummaries } from "../background/passkeySummaries";
import { KeeLog } from "../common/Logger";
import findEntriesJson from "./dto/fixtures/findEntries-v2.json";

const entries = findEntriesJson as unknown as EntryDto2[];
const exampleLogin = entries.find(e => e.title === "Example login");
const dbSummary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(entries[0].db as any);

const PASSKEY: EntryPasskey = {
    rpId: "github.com",
    userName: "alice@example.test",
    credentialId: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    siteUnknown: false
};

afterEach(() => {
    vi.restoreAllMocks();
});

describe("Entry.parsePasskey", () => {
    it("copies a valid summary", () => {
        expect(Entry.parsePasskey({ ...PASSKEY })).toEqual(PASSKEY);
    });

    it("returns undefined for an absent or null summary without logging", () => {
        const warn = vi.spyOn(KeeLog, "warn");
        expect(Entry.parsePasskey(undefined)).toBeUndefined();
        expect(Entry.parsePasskey(null)).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["a string", "github.com"],
        ["an array", [PASSKEY]],
        ["an empty rpId", { ...PASSKEY, rpId: "" }],
        ["an rpId longer than 253 characters", { ...PASSKEY, rpId: "a".repeat(254) }],
        ["a non-string userName", { ...PASSKEY, userName: 7 }],
        ["a userName longer than 512 characters", { ...PASSKEY, userName: "u".repeat(513) }],
        ["a credentialId with padding", { ...PASSKEY, credentialId: "AAEC==" }],
        ["a credentialId with standard base64 characters", { ...PASSKEY, credentialId: "AA+/" }],
        ["an empty credentialId", { ...PASSKEY, credentialId: "" }],
        ["a siteUnknown that is not a boolean", { ...PASSKEY, siteUnknown: "no" }],
        ["a missing siteUnknown", { rpId: PASSKEY.rpId, userName: PASSKEY.userName, credentialId: PASSKEY.credentialId }]
    ])("drops %s", (_label, value) => {
        expect(Entry.parsePasskey(value)).toBeUndefined();
    });

    it("logs an invalid summary without its credential id", () => {
        const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => undefined);
        Entry.parsePasskey({ ...PASSKEY, siteUnknown: "no" });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toContain(PASSKEY.credentialId);
    });
});

describe("passkey passthrough", () => {
    it("reads the passkey summary of a v2 entry", () => {
        const entry = Entry.fromKPRPCEntryDTO2({ ...exampleLogin, passkey: { ...PASSKEY } } as EntryDto2, dbSummary);
        expect(entry.passkey).toEqual(PASSKEY);
    });

    it("leaves passkey undefined for a v2 entry without one", () => {
        const entry = Entry.fromKPRPCEntryDTO2({ ...exampleLogin } as EntryDto2, dbSummary);
        expect(entry.passkey).toBeUndefined();
    });

    it("copies the summary from a light v2 entry, and drops an invalid one", () => {
        const light = (passkey: unknown) =>
            ({
                urls: ["https://github.com/"],
                title: "GitHub",
                uniqueID: "Z2l0aHViLTAwMQ==",
                usernameName: "Username",
                usernameValue: "alice",
                icon: { index: "0" },
                authenticationMethods: ["passkey"],
                passkey
            }) as unknown as LightEntryDto2;
        expect(EntrySummary.fromKPRPCLightEntryDto2(light({ ...PASSKEY }), "/", "personal.kdbx").passkey).toEqual(PASSKEY);
        expect(EntrySummary.fromKPRPCLightEntryDto2(light({ rpId: "x" }), "/", "personal.kdbx").passkey).toBeUndefined();
    });

    it("carries the entry's passkey into its summary", () => {
        const entry = Entry.fromKPRPCEntryDTO2({ ...exampleLogin, passkey: { ...PASSKEY } } as EntryDto2, dbSummary);
        expect(EntrySummary.fromEntry(entry).passkey).toEqual(PASSKEY);
    });

    it("is never written back: the v2 DTO has no passkey member and no credential id", () => {
        const entry = Entry.fromKPRPCEntryDTO2({ ...exampleLogin, passkey: { ...PASSKEY } } as EntryDto2, dbSummary);
        for (const dto of [Entry.toKPRPCEntryDTO2(entry), Entry.toKPRPCEntryDTO2(entry, true, true)]) {
            expect(dto).not.toHaveProperty("passkey");
            expect(JSON.stringify(dto)).not.toContain(PASSKEY.credentialId);
        }
    });
});

describe("withoutPasskeySummaries (what a page or the Kee Vault page is given)", () => {
    it("removes every passkey member, at any depth, from a copy", () => {
        const entry = Entry.fromKPRPCEntryDTO2({ ...exampleLogin, passkey: { ...PASSKEY } } as EntryDto2, dbSummary);
        const copy = withoutPasskeySummaries([entry]);
        expect(JSON.stringify(copy)).not.toContain(PASSKEY.credentialId);
        expect(copy[0]).not.toHaveProperty("passkey");
        expect(copy[0].title).toBe(entry.title);
        expect(copy[0].fields.length).toBe(entry.fields.length);
        // The live entry is not changed.
        expect(entry.passkey).toEqual(PASSKEY);
    });

    it("keeps everything else as it is", () => {
        expect(withoutPasskeySummaries({ a: [1, "two", null], b: { c: true } })).toEqual({ a: [1, "two", null], b: { c: true } });
    });
});

describe("search by the passkey's site (rpId)", () => {
    function searchOver(summaries: EntrySummary[], term: string, searchURLs = true): EntrySummary[] {
        const database = new Database({
            fileName: "personal.kdbx",
            name: "Personal",
            root: new Group({ title: "root", entrySummaries: summaries })
        });
        const state = { KeePassDatabases: [database], ActiveKeePassDatabaseIndex: 0 } as any;
        const search = new SearcherAll(state, { version: 1, searchAllDatabases: true, searchURLs });
        return search.execute(term, null, null) as EntrySummary[];
    }

    const summary = (title: string, passkey?: EntryPasskey, url = "https://login.example.com/") =>
        new EntrySummary({
            title,
            url,
            uRLs: [url],
            uuid: "ZW50cnktMDAx",
            dbFileName: "personal.kdbx",
            usernameValue: "alice",
            authenticationMethods: passkey ? ["passkey"] : undefined,
            passkey
        });

    it("finds a passkey-only entry by the site of its passkey, in any case", () => {
        const results = searchOver([summary("Passkey only", PASSKEY)], "GitHub.com");
        expect(results.map(r => r.title)).toEqual(["Passkey only"]);
    });

    it("does not find an entry by the site of a passkey when URL search is off", () => {
        expect(searchOver([summary("Passkey only", PASSKEY)], "github.com", false)).toEqual([]);
    });

    it("ranks a site-of-passkey match below a URL match", () => {
        const byUrl = searchOver([summary("By URL")], "example");
        // Only the passkey's site matches here (the entry's URL does not contain the term).
        const byPasskey = searchOver([summary("By passkey", { ...PASSKEY, rpId: "example.org" }, "https://other.test/")], "example");
        expect(byPasskey[0].relevanceScore).toBe(PASSKEY_RPID_WEIGHT);
        expect(byUrl[0].relevanceScore).toBeGreaterThan(byPasskey[0].relevanceScore);
    });
});
