import { describe, expect, it, vi } from "vitest";
import { FIELD_HINT_MAX_NAMES, FIELD_HINT_TTL_MS, FieldHintsCache } from "../background/fieldHints";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";

// The class under test does not use the Kee singleton; mocking it keeps the background runtime out.
vi.mock("../background/KF", () => ({ kee: {} }));

const SECRET_VALUE = "SECRET-HINT-VALUE-3c1d";

function entry(uuid: string, fields: { id?: string; name?: string; value?: string }[]) {
    return new Entry({
        uuid,
        title: "SECRET-HINT-TITLE-" + uuid,
        URLs: ["https://example.com/"],
        fields: fields.map(
            f =>
                new Field({
                    name: "Field",
                    type: "text",
                    value: f.value ?? SECRET_VALUE,
                    locators: [new Locator({ id: f.id ?? "", name: f.name ?? "", type: "text" })]
                })
        )
    });
}

function setup(entries: Entry[] | Error, unlocked = true) {
    let clock = 1_000_000;
    const findLogins = vi.fn(async () => {
        if (entries instanceof Error) throw entries;
        return entries;
    });
    const cache = new FieldHintsCache({
        isUnlocked: () => unlocked,
        findLogins,
        now: () => clock
    });
    return {
        cache,
        findLogins,
        advance: (ms: number) => {
            clock += ms;
        }
    };
}

describe("field hints cache", () => {
    it("returns nothing and never calls findLogins while locked", async () => {
        const { cache, findLogins } = setup([entry("a", [{ id: "customerNo" }])], false);
        expect(await cache.hintsFor("https://example.com/login")).toEqual([]);
        expect(findLogins).not.toHaveBeenCalled();
    });

    it("collects ids and names from every field, de-duplicated, without values", async () => {
        const { cache } = setup([
            entry("a", [{ id: "customerNo", name: "cust" }, { id: "", name: "" }]),
            entry("b", [{ id: "customerNo", name: "other" }, { name: "cust" }])
        ]);
        const names = await cache.hintsFor("https://example.com/login");
        expect(names.sort()).toEqual(["cust", "customerNo", "other"]);
        expect(names).not.toContain("");
        expect(JSON.stringify(names)).not.toContain(SECRET_VALUE);
        expect(JSON.stringify(names)).not.toContain("SECRET-HINT-TITLE");
    });

    it("caches per URL ignoring the fragment, and refetches after the TTL", async () => {
        const { cache, findLogins, advance } = setup([entry("a", [{ id: "x" }])]);
        await cache.hintsFor("https://example.com/login#one");
        await cache.hintsFor("https://example.com/login#two");
        expect(findLogins).toHaveBeenCalledTimes(1);

        advance(FIELD_HINT_TTL_MS - 1);
        await cache.hintsFor("https://example.com/login");
        expect(findLogins).toHaveBeenCalledTimes(1);

        advance(2);
        await cache.hintsFor("https://example.com/login");
        expect(findLogins).toHaveBeenCalledTimes(2);
    });

    it("keeps separate answers for separate URLs", async () => {
        const { cache, findLogins } = setup([entry("a", [{ id: "x" }])]);
        await cache.hintsFor("https://example.com/login");
        await cache.hintsFor("https://example.com/other");
        expect(findLogins).toHaveBeenCalledTimes(2);
    });

    it("clear() forces the next lookup to call findLogins again", async () => {
        const { cache, findLogins } = setup([entry("a", [{ id: "x" }])]);
        await cache.hintsFor("https://example.com/login");
        cache.clear();
        await cache.hintsFor("https://example.com/login");
        expect(findLogins).toHaveBeenCalledTimes(2);
    });

    it("returns an empty list for a failed lookup and does not cache it", async () => {
        const { cache, findLogins } = setup(new Error("KeePassRPC unavailable"));
        expect(await cache.hintsFor("https://example.com/login")).toEqual([]);
        expect(await cache.hintsFor("https://example.com/login")).toEqual([]);
        expect(findLogins).toHaveBeenCalledTimes(2);
    });

    it("caps the list at the maximum number of names", async () => {
        const fields = Array.from({ length: 300 }, (_, i) => ({ id: "field" + i }));
        const { cache } = setup([entry("a", fields)]);
        const names = await cache.hintsFor("https://example.com/login");
        expect(names.length).toBe(FIELD_HINT_MAX_NAMES);
    });

    it("leaves out entries hidden by expiry", async () => {
        const visible = entry("visible", [{ id: "shown" }]);
        const hidden = entry("hidden", [{ id: "secretIdOfHiddenEntry" }]);
        const findLogins = vi.fn(async () => [visible, hidden]);
        const cache = new FieldHintsCache({
            isUnlocked: () => true,
            findLogins,
            isHidden: e => e.uuid === "hidden",
            now: () => 0
        });
        expect(await cache.hintsFor("https://example.com/login")).toEqual(["shown"]);
    });
});
