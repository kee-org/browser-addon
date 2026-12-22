import { describe, expect, it } from "vitest";
import { Database } from "../common/model/Database";
import { Entry } from "../common/model/Entry";
import { EntrySummary } from "../common/model/EntrySummary";
import { Field } from "../common/model/Field";
import { Group } from "../common/model/Group";
import { LightEntryDto2 } from "../common/model/KPRPCDTOs";
import { SearcherAll } from "../common/SearcherAll";
import { hintForEntries } from "../background/signInFlow";
import { withoutPasskeyOnly } from "../background/passkeyOnlyEntries";
import { usableNetworkAuthEntries } from "../background/networkAuthEntries";
import type { FlowHint } from "../common/signInFlowTypes";

// C5: Kee never form-fills an entry whose authenticationMethods is exactly ["passkey"]. Such entries
// stay in popup search, with a chip.

describe("C5: Entry.isPasskeyOnly", () => {
    it.each([
        [["passkey"], true],
        [["password"], false],
        [["password", "passkey"], false],
        [["passkey", "password"], false],
        [["passkey", "passkey"], false],
        [["Passkey"], false],
        [[], false],
        [undefined, false]
    ])("authenticationMethods %j gives %s", (methods, expected) => {
        expect(Entry.isPasskeyOnly({ authenticationMethods: methods })).toBe(expected);
    });

    it("is false for an entry with no authenticationMethods member (v1 and new entries)", () => {
        expect(Entry.isPasskeyOnly(new Entry({ title: "x" }))).toBe(false);
    });

    it("works on an EntrySummary as well as an Entry", () => {
        expect(Entry.isPasskeyOnly(new EntrySummary({ authenticationMethods: ["passkey"] }))).toBe(true);
        expect(Entry.isPasskeyOnly(new EntrySummary({ authenticationMethods: ["password"] }))).toBe(false);
    });
});

describe("C5: withoutPasskeyOnly (background choke point)", () => {
    it("removes passkey-only entries and keeps the others, including undefined", () => {
        const passkey = new Entry({ uuid: "p", authenticationMethods: ["passkey"] });
        const both = new Entry({ uuid: "b", authenticationMethods: ["password", "passkey"] });
        const password = new Entry({ uuid: "w", authenticationMethods: ["password"] });
        const legacy = new Entry({ uuid: "v1" });
        const kept = withoutPasskeyOnly([passkey, both, password, legacy]);
        expect(kept.map(e => e.uuid)).toEqual(["b", "w", "v1"]);
    });

    it("returns an empty list for null or undefined input", () => {
        expect(withoutPasskeyOnly(undefined)).toEqual([]);
        expect(withoutPasskeyOnly(null)).toEqual([]);
    });

    it("does not change the input array", () => {
        const input = [new Entry({ uuid: "p", authenticationMethods: ["passkey"] })];
        withoutPasskeyOnly(input);
        expect(input.length).toBe(1);
    });
});

describe("C5: HTTP auth never picks a passkey-only entry", () => {
    it("drops a passkey-only entry even when it has a password field", () => {
        const entry = new Entry({
            uuid: "p",
            authenticationMethods: ["passkey"],
            fields: [
                new Field({ type: "text", value: "alice" }),
                new Field({ type: "password", value: "" })
            ]
        });
        const usable = usableNetworkAuthEntries([entry], "remind", Date.now());
        expect(usable).toEqual([]);
    });

    it("keeps a password entry that has a passkey as well", () => {
        const entry = new Entry({
            uuid: "b",
            authenticationMethods: ["password", "passkey"],
            fields: [
                new Field({ type: "text", value: "alice" }),
                new Field({ type: "password", value: "secret" })
            ]
        });
        expect(usableNetworkAuthEntries([entry], "remind", Date.now()).map(e => e.uuid)).toEqual(["b"]);
    });
});

describe("C5: search still finds passkey-only entries and marks them", () => {
    const light = (uniqueID: string, title: string, authenticationMethods: string[]) =>
        ({
            urls: ["https://login.example.com/"],
            title,
            uniqueID,
            usernameName: "Username",
            usernameValue: "alice",
            icon: { index: "0" },
            authenticationMethods
        }) as unknown as LightEntryDto2;

    function searchOver(summaries: EntrySummary[], term: string): EntrySummary[] {
        const database = new Database({
            fileName: "personal.kdbx",
            name: "Personal",
            root: new Group({ title: "root", entrySummaries: summaries })
        });
        const state = { KeePassDatabases: [database], ActiveKeePassDatabaseIndex: 0 } as any;
        const search = new SearcherAll(state, { version: 1, searchAllDatabases: true });
        return search.execute(term, null, null) as EntrySummary[];
    }

    it("returns a passkey-only summary with authenticationMethods and the passkey flag", () => {
        const summaries = [
            EntrySummary.fromKPRPCLightEntryDto2(light("cGFzcw==", "Passkey login", ["passkey"]), "/", "personal.kdbx"),
            EntrySummary.fromKPRPCLightEntryDto2(light("cGFzcw2=", "Password login", ["password"]), "/", "personal.kdbx")
        ];
        const results = searchOver(summaries, "login");
        const passkey = results.find(r => r.title === "Passkey login");
        expect(passkey, "the passkey-only entry is still found").toBeDefined();
        expect(passkey.authenticationMethods).toEqual(["passkey"]);
        expect(Entry.isPasskeyOnly(passkey)).toBe(true);
        expect(Entry.isPasskeyOnly(results.find(r => r.title === "Password login"))).toBe(false);
    });

    it("keeps authenticationMethods undefined for a v1 summary", () => {
        const v1 = new EntrySummary({ uuid: "v1", title: "Legacy login", uRLs: ["https://login.example.com/"] });
        expect(v1.authenticationMethods).toBeUndefined();
        expect(Entry.isPasskeyOnly(v1)).toBe(false);
    });

    it("EntrySummary.fromEntry carries the passkey flag from the entry", () => {
        const entry = new Entry({ uuid: "p", title: "Passkey login", URLs: ["https://login.example.com/"], authenticationMethods: ["passkey"] });
        expect(EntrySummary.fromEntry(entry).authenticationMethods).toEqual(["passkey"]);
    });

    it("drops invalid authenticationMethods values from a summary", () => {
        const summary = EntrySummary.fromKPRPCLightEntryDto2(
            light("cGFzcw==", "Odd", "passkey" as unknown as string[]),
            "/",
            "personal.kdbx"
        );
        expect(summary.authenticationMethods).toBeUndefined();
    });
});

describe("C5: the sign-in flow cannot pick a filtered entry", () => {
    const hintFor = (uuid: string): FlowHint => ({
        entry: { uuid, dbFileName: "personal.kdbx", origin: "filled" } as FlowHint["entry"],
        expectedStep: 1,
        priorAutoSubmits: [],
        autoSubmitLimitReached: false
    });

    it("drops a flow entry that is passkey-only, because the offered list no longer has it", () => {
        const offered = withoutPasskeyOnly([
            new Entry({ uuid: "passkey-only", database: { fileName: "personal.kdbx" } as any, authenticationMethods: ["passkey"] }),
            new Entry({ uuid: "password", database: { fileName: "personal.kdbx" } as any, authenticationMethods: ["password"] })
        ]);
        const hint = hintForEntries(hintFor("passkey-only"), offered);
        expect(hint.entry).toBeUndefined();
    });

    it("keeps a flow entry that is a password entry", () => {
        const offered = withoutPasskeyOnly([
            new Entry({ uuid: "password", database: { fileName: "personal.kdbx" } as any, authenticationMethods: ["password", "passkey"] })
        ]);
        const hint = hintForEntries(hintFor("password"), offered);
        expect(hint.entry?.uuid).toBe("password");
    });
});

describe("P3.8: Entry.hasPasskey", () => {
    it.each([
        [["passkey"], true],
        [["password", "passkey"], true],
        [["passkey", "password"], true],
        [["password"], false],
        [["Passkey"], false],
        [[], false],
        [undefined, false]
    ])("authenticationMethods %j gives %s", (methods, expected) => {
        expect(Entry.hasPasskey({ authenticationMethods: methods })).toBe(expected);
    });

    it("is false for an entry with no authenticationMethods member (v1 and new entries)", () => {
        expect(Entry.hasPasskey(new Entry({ title: "x" }))).toBe(false);
    });

    it("works on an EntrySummary as well as an Entry", () => {
        expect(Entry.hasPasskey(new EntrySummary({ authenticationMethods: ["password", "passkey"] }))).toBe(true);
        expect(Entry.hasPasskey(new EntrySummary({ authenticationMethods: ["password"] }))).toBe(false);
    });

    it("every passkey-only entry also has a passkey, and filtering is unchanged", () => {
        const both = { authenticationMethods: ["password", "passkey"] };
        const only = { authenticationMethods: ["passkey"] };
        expect(Entry.isPasskeyOnly(only)).toBe(true);
        expect(Entry.hasPasskey(only)).toBe(true);
        // An entry with a password is not passkey-only, so it stays fillable
        expect(Entry.isPasskeyOnly(both)).toBe(false);
        expect(Entry.hasPasskey(both)).toBe(true);
    });
});
