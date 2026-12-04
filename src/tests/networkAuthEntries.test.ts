import { describe, expect, it } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { sortByRealm, toEntryViews, usableNetworkAuthEntries } from "../background/networkAuthEntries";

const PASSWORD = "pw-secret-value";

const entryWith = (title: string, extra: Partial<Entry> = {}, withPassword = true, withUsername = true) =>
    new Entry({
        uuid: title,
        title,
        URLs: ["https://" + title + "/"],
        database: { name: "Main", fileName: "main.kdbx" } as any,
        parentGroup: { path: "Work/Sites" } as any,
        fields: [
            ...(withUsername
                ? [new Field({ name: "Username", type: "text", value: "user@" + title, locators: [new Locator({ type: "text" })] })]
                : []),
            ...(withPassword
                ? [new Field({ name: "Password", type: "password", value: PASSWORD, locators: [new Locator({ type: "password" })] })]
                : [])
        ],
        ...extra
    });

describe("sortByRealm", () => {
    it("puts entries whose httpRealm matches first", () => {
        const a = entryWith("a");
        const b = entryWith("b", { httpRealm: "Router" });
        const c = entryWith("c");
        const d = entryWith("d", { httpRealm: "Router" });

        const sorted = sortByRealm([a, b, c, d], "Router");

        expect(sorted.map(e => e.title)).toEqual(["b", "d", "a", "c"]);
    });

    it("keeps the original order among entries that are equal", () => {
        const entries = [entryWith("x"), entryWith("y", { httpRealm: "Other" }), entryWith("z")];

        expect(sortByRealm(entries, "Router").map(e => e.title)).toEqual(["x", "y", "z"]);
    });

    it("does not change the input array", () => {
        const entries = [entryWith("a"), entryWith("b", { httpRealm: "Router" })];
        const before = entries.slice();

        const sorted = sortByRealm(entries, "Router");

        expect(sorted).not.toBe(entries);
        expect(entries).toEqual(before);
        expect(entries.map(e => e.title)).toEqual(["a", "b"]);
    });

    it("keeps the order when no entry matches the realm", () => {
        const entries = [entryWith("p"), entryWith("q", { httpRealm: "Else" })];

        expect(sortByRealm(entries, "Router").map(e => e.title)).toEqual(["p", "q"]);
    });
});

describe("toEntryViews", () => {
    it("contains no password value anywhere", () => {
        const views = toEntryViews([entryWith("one"), entryWith("two")]);

        expect(JSON.stringify(views)).not.toContain(PASSWORD);
        expect(JSON.stringify(views)).not.toContain("pw-");
    });

    it("carries the display fields and the index in the given array", () => {
        const views = toEntryViews([entryWith("one", { icon: { version: 1, iconImageData: "ABC" } as any })]);

        expect(views).toEqual([
            {
                index: 0,
                title: "one",
                username: "user@one",
                dbName: "Main",
                groupPath: "Work/Sites",
                iconImageData: "ABC"
            }
        ]);
    });

    it("uses an empty username when the entry has no username value", () => {
        const views = toEntryViews([entryWith("nouser", {}, true, false)]);

        expect(views[0].username).toBe("");
    });
});

describe("usableNetworkAuthEntries", () => {
    it("drops entries without a password field or without a username field", () => {
        const entries = [
            entryWith("good"),
            entryWith("nopassword", {}, false, true),
            entryWith("nousername", {}, true, false)
        ];

        const usable = usableNetworkAuthEntries(entries, "remind", Date.now());

        expect(usable.map(e => e.title)).toEqual(["good"]);
    });

    it("returns an empty list for null or undefined", () => {
        expect(usableNetworkAuthEntries(null, "remind", Date.now())).toEqual([]);
        expect(usableNetworkAuthEntries(undefined, "remind", Date.now())).toEqual([]);
    });

    it("drops expired entries only in hide mode", () => {
        const now = Date.parse("2020-01-01T00:00:00Z");
        const expired = entryWith("expired", { expiryTime: "2019-01-01T00:00:00Z" });

        expect(usableNetworkAuthEntries([expired], "remind", now)).toHaveLength(1);
        expect(usableNetworkAuthEntries([expired], "hide", now)).toHaveLength(0);
    });
});
