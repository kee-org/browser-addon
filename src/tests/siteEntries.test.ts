import { describe, expect, it } from "vitest";
import { Database } from "../common/model/Database";
import { EntrySummary } from "../common/model/EntrySummary";
import { Group } from "../common/model/Group";
import { siteEntriesFor } from "../common/siteEntries";
import { matchesSearchTerm, siteEntriesSectionEntries } from "../popup/siteEntriesSection";

function entry(uuid: string, title: string, uRLs: any[]): EntrySummary {
    return new EntrySummary({ uuid, title, uRLs: uRLs as string[], url: uRLs[0] });
}

function db(fileName: string, entries: EntrySummary[], groups: Group[] = []): Database {
    return new Database({
        fileName,
        name: fileName,
        root: new Group({ title: "root", entrySummaries: entries, groups })
    });
}

const uuids = (list: EntrySummary[]) => list.map(e => e.uuid);

describe("siteEntriesFor ranking", () => {
    it("ranks same host with matching path prefix above same host above same registrable domain", () => {
        const databases = [
            db("a.kdbx", [
                entry("site", "Site", ["https://sub.example.com/"]),
                entry("host", "Host", ["https://login.example.com/"]),
                entry("path", "Path", ["https://login.example.com/account"])
            ])
        ];
        const result = siteEntriesFor("https://login.example.com/account/2fa", databases);
        expect(uuids(result)).toEqual(["path", "host", "site"]);
    });

    it("does not treat an entry path as a prefix when only part of a segment matches", () => {
        const databases = [db("a.kdbx", [entry("acc", "Acc", ["https://example.com/account"])])];
        const result = siteEntriesFor("https://example.com/accounts/settings", databases);
        expect(uuids(result)).toEqual(["acc"]);
        // Still listed (same host) but not as a path-prefix match: compare with a true prefix.
        const other = [
            db("a.kdbx", [
                entry("acc", "Acc", ["https://example.com/account"]),
                entry("accs", "Accs", ["https://example.com/accounts"])
            ])
        ];
        expect(uuids(siteEntriesFor("https://example.com/accounts/settings", other))).toEqual([
            "accs",
            "acc"
        ]);
    });

    it("treats a trailing slash on the entry path the same as no path", () => {
        const databases = [
            db("a.kdbx", [
                entry("slash", "Slash", ["https://example.com/login/"]),
                entry("plain", "Plain", ["https://example.com/login"]),
                entry("root", "Root", ["https://example.com/"])
            ])
        ];
        const result = siteEntriesFor("https://example.com/login/step", databases);
        expect(uuids(result)).toEqual(["plain", "slash", "root"]);
    });

    it("sorts equal ranks by title, case-insensitively, then by uuid", () => {
        const databases = [
            db("a.kdbx", [
                entry("3", "beta", ["https://example.com/"]),
                entry("1", "Alpha", ["https://example.com/"]),
                entry("2", "alpha", ["https://example.com/"])
            ])
        ];
        const result = siteEntriesFor("https://example.com/", databases);
        expect(uuids(result)).toEqual(["1", "2", "3"]);
    });

    it("ranks an entry by its best matching URL", () => {
        const databases = [
            db("a.kdbx", [
                entry("multi", "Multi", ["https://other.org/", "https://example.com/login"]),
                entry("single", "Single", ["https://example.com/"])
            ])
        ];
        const result = siteEntriesFor("https://example.com/login", databases);
        expect(uuids(result)).toEqual(["multi", "single"]);
    });
});

describe("siteEntriesFor site matching", () => {
    it("does not list other registrable domains", () => {
        const databases = [db("a.kdbx", [entry("other", "Other", ["https://example.org/"])])];
        expect(siteEntriesFor("https://example.com/", databases)).toEqual([]);
    });

    it("matches subdomains of the same registrable domain", () => {
        const databases = [db("a.kdbx", [entry("www", "WWW", ["https://www.example.co.uk/"])])];
        expect(uuids(siteEntriesFor("https://login.example.co.uk/", databases))).toEqual(["www"]);
    });

    it("does not treat a public suffix as the same site", () => {
        const databases = [db("a.kdbx", [entry("other", "Other", ["https://other.co.uk/"])])];
        expect(siteEntriesFor("https://example.co.uk/", databases)).toEqual([]);
    });

    it("ignores ports", () => {
        const databases = [db("a.kdbx", [entry("p", "P", ["https://example.com:8443/"])])];
        expect(uuids(siteEntriesFor("https://example.com/", databases))).toEqual(["p"]);
    });

    it("compares hosts case-insensitively", () => {
        const databases = [db("a.kdbx", [entry("c", "C", ["https://EXAMPLE.com/"])])];
        expect(uuids(siteEntriesFor("https://example.COM/", databases))).toEqual(["c"]);
    });

    it("matches different IPv4 hosts only when they are identical", () => {
        const databases = [
            db("a.kdbx", [
                entry("ip10", "Ten", ["http://192.168.1.10/"]),
                entry("ip11", "Eleven", ["http://192.168.1.11/"])
            ])
        ];
        expect(uuids(siteEntriesFor("http://192.168.1.10:8080/", databases))).toEqual(["ip10"]);
        expect(siteEntriesFor("http://192.168.1.12/", databases)).toEqual([]);
    });

    it("does not match a different IP just because the first octets agree", () => {
        const databases = [db("a.kdbx", [entry("ip", "IP", ["http://10.0.0.1/"])])];
        expect(siteEntriesFor("http://10.0.1.1/", databases)).toEqual([]);
    });

    it("matches localhost by exact host and ignores its port", () => {
        const databases = [
            db("a.kdbx", [
                entry("local", "Local", ["http://localhost:3000/app"]),
                entry("loop", "Loopback", ["http://127.0.0.1/"])
            ])
        ];
        expect(uuids(siteEntriesFor("http://localhost:8080/app/x", databases))).toEqual([
            "local"
        ]);
        expect(uuids(siteEntriesFor("http://127.0.0.1:9000/", databases))).toEqual(["loop"]);
    });

    it("does not match localhost to other hosts", () => {
        const databases = [db("a.kdbx", [entry("ex", "Ex", ["http://example.com/"])])];
        expect(siteEntriesFor("http://localhost/", databases)).toEqual([]);
    });

    it("accepts entry URLs stored without a scheme", () => {
        const databases = [db("a.kdbx", [entry("bare", "Bare", ["example.com/login"])])];
        expect(uuids(siteEntriesFor("https://example.com/login", databases))).toEqual(["bare"]);
    });
});

describe("siteEntriesFor scheme handling", () => {
    it("lists an https-only entry on an http tab, ranked after every other match", () => {
        const databases = [
            db("a.kdbx", [
                entry("secure", "Secure", ["https://example.com/"]),
                entry("sameSiteOther", "Other", ["https://login.example.com/"]),
                entry("httpOnly", "Plain", ["http://example.com/"])
            ])
        ];
        const result = siteEntriesFor("http://example.com/", databases);
        expect(uuids(result)).toEqual(["httpOnly", "sameSiteOther", "secure"]);
    });

    it("does not demote an entry that has at least one http URL", () => {
        const databases = [
            db("a.kdbx", [
                entry("mixed", "Mixed", ["https://example.org/", "http://example.com/"]),
                entry("plain", "Plain", ["http://login.example.com/"])
            ])
        ];
        const result = siteEntriesFor("http://example.com/", databases);
        expect(uuids(result)).toEqual(["mixed", "plain"]);
    });

    it("does not demote https entries on an https tab", () => {
        const databases = [
            db("a.kdbx", [
                entry("a", "A", ["https://example.com/"]),
                entry("b", "B", ["https://login.example.com/"])
            ])
        ];
        expect(uuids(siteEntriesFor("https://example.com/", databases))).toEqual(["a", "b"]);
    });

    it("returns nothing for non-web tab URLs", () => {
        const databases = [db("a.kdbx", [entry("f", "F", ["https://example.com/"])])];
        expect(siteEntriesFor("chrome://extensions/", databases)).toEqual([]);
        expect(siteEntriesFor("file:///home/me/index.html", databases)).toEqual([]);
        expect(siteEntriesFor("about:blank", databases)).toEqual([]);
    });
});

describe("siteEntriesFor inputs and limits", () => {
    it("searches every database and nested groups", () => {
        const nested = new Group({
            title: "Child",
            entrySummaries: [entry("deep", "Deep", ["https://example.com/deep"])]
        });
        const databases = [
            db("one.kdbx", [entry("one", "One", ["https://example.com/"])]),
            db("two.kdbx", [], [nested])
        ];
        const result = siteEntriesFor("https://example.com/deep", databases);
        expect(uuids(result)).toEqual(["deep", "one"]);
    });

    it("keeps entries with the same uuid from different databases", () => {
        const databases = [
            db("one.kdbx", [entry("same", "Same", ["https://example.com/"])]),
            db("two.kdbx", [entry("same", "Same", ["https://example.com/"])])
        ];
        expect(siteEntriesFor("https://example.com/", databases)).toHaveLength(2);
    });

    it("caps the result at max (default 30)", () => {
        const many = Array.from({ length: 40 }, (_, i) =>
            entry("e" + String(i).padStart(2, "0"), "T" + i, ["https://example.com/"])
        );
        const databases = [db("a.kdbx", many)];
        expect(siteEntriesFor("https://example.com/", databases)).toHaveLength(30);
        expect(siteEntriesFor("https://example.com/", databases, 5)).toHaveLength(5);
        expect(siteEntriesFor("https://example.com/", databases, 0)).toEqual([]);
    });

    it("returns the summaries without changing them", () => {
        const e = entry("keep", "Keep", ["https://example.com/"]);
        const databases = [db("a.kdbx", [e])];
        const result = siteEntriesFor("https://example.com/", databases);
        expect(result[0]).toBe(e);
        expect(e.relevanceScore).toBeUndefined();
        expect(e.fullDetails).toBeUndefined();
    });

    it("returns [] for empty or missing inputs", () => {
        const databases = [db("a.kdbx", [entry("x", "X", ["https://example.com/"])])];
        expect(siteEntriesFor(undefined, databases)).toEqual([]);
        expect(siteEntriesFor(null, databases)).toEqual([]);
        expect(siteEntriesFor("", databases)).toEqual([]);
        expect(siteEntriesFor("https://example.com/", undefined)).toEqual([]);
        expect(siteEntriesFor("https://example.com/", null)).toEqual([]);
        expect(siteEntriesFor("https://example.com/", [])).toEqual([]);
    });

    it("skips entries with no URLs, malformed URLs and non-web schemes", () => {
        const databases = [
            db("a.kdbx", [
                entry("none", "None", []),
                entry("bad", "Bad", ["http://", "https://exa mple.com", "not a url at all ::", null, 42]),
                entry("app", "App", ["androidapp://com.example.app"]),
                entry("good", "Good", ["https://example.com/"])
            ])
        ];
        expect(uuids(siteEntriesFor("https://example.com/", databases))).toEqual(["good"]);
    });

    it("tolerates groups and entries that are missing fields", () => {
        const databases = [
            { fileName: "x.kdbx", root: { entrySummaries: null, groups: undefined } } as any,
            null,
            db("a.kdbx", [entry("y", "Y", ["https://example.com/"])])
        ];
        expect(uuids(siteEntriesFor("https://example.com/", databases))).toEqual(["y"]);
    });
});

describe("siteEntriesSectionEntries", () => {
    const databases = [db("a.kdbx", [entry("y", "Y", ["https://example.com/"])])];
    const base = {
        connected: true,
        loginsFound: false,
        currentSearchTerm: null as string,
        saveViewVisible: false,
        tabUrl: "https://example.com/2fa",
        databases
    };

    it("lists site entries when nothing else is showing", () => {
        expect(uuids(siteEntriesSectionEntries(base))).toEqual(["y"]);
    });

    it("hides the section when a login form match was reported", () => {
        expect(siteEntriesSectionEntries({ ...base, loginsFound: true })).toEqual([]);
    });

    it("keeps the section while a search term matches its entries", () => {
        expect(uuids(siteEntriesSectionEntries({ ...base, currentSearchTerm: "exa" }))).toEqual(["y"]);
    });

    it("hides the section while a search term matches none of its entries", () => {
        expect(siteEntriesSectionEntries({ ...base, currentSearchTerm: "zzz" })).toEqual([]);
    });

    it("filters the section by every search word, ignoring case", () => {
        const many = [
            db("a.kdbx", [
                entry("bank", "Bank Login", ["https://example.com/"]),
                entry("mail", "Mail", ["https://example.com/"])
            ])
        ];
        const input = { ...base, databases: many };
        expect(uuids(siteEntriesSectionEntries({ ...input, currentSearchTerm: "BANK login" }))).toEqual(["bank"]);
        expect(siteEntriesSectionEntries({ ...input, currentSearchTerm: "bank mail" })).toEqual([]);
    });

    it("treats a whitespace-only search term as no search", () => {
        expect(uuids(siteEntriesSectionEntries({ ...base, currentSearchTerm: "   " }))).toEqual(["y"]);
    });

    it("hides the section while the save view is shown", () => {
        expect(siteEntriesSectionEntries({ ...base, saveViewVisible: true })).toEqual([]);
    });

    it("hides the section when not connected", () => {
        expect(siteEntriesSectionEntries({ ...base, connected: false })).toEqual([]);
    });

    it("hides the section when there are no databases or no tab URL", () => {
        expect(siteEntriesSectionEntries({ ...base, databases: [] })).toEqual([]);
        expect(siteEntriesSectionEntries({ ...base, tabUrl: "" })).toEqual([]);
    });

    it("hides the section for a non-web tab", () => {
        expect(siteEntriesSectionEntries({ ...base, tabUrl: "about:addons" })).toEqual([]);
    });
});

describe("matchesSearchTerm", () => {
    const summary = new EntrySummary({
        uuid: "m",
        title: "Work Email",
        usernameValue: "alice@corp.test",
        path: "Root/Business",
        uRLs: ["https://mail.corp.test/login", "https://corp.test/"]
    });

    it("matches title, username, URLs and group path", () => {
        expect(matchesSearchTerm(summary, "email")).toBe(true);
        expect(matchesSearchTerm(summary, "ALICE")).toBe(true);
        expect(matchesSearchTerm(summary, "mail.corp")).toBe(true);
        expect(matchesSearchTerm(summary, "business")).toBe(true);
    });

    it("requires every word to match", () => {
        expect(matchesSearchTerm(summary, "work alice")).toBe(true);
        expect(matchesSearchTerm(summary, "work bob")).toBe(false);
    });

    it("matches an empty or whitespace-only term", () => {
        expect(matchesSearchTerm(summary, "")).toBe(true);
        expect(matchesSearchTerm(summary, "  ")).toBe(true);
    });
});
