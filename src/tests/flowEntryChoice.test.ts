// The sign-in flow picks an entry from the entry Kee filled or the user picked earlier, and from the
// username the user typed or the page holds. The page's own username wins over a remembered entry.
import { describe, expect, it } from "vitest";
import { chooseEntryForFlow } from "../page/flowEntryChoice";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { Database } from "../common/model/Database";
import type { FlowHint } from "../common/signInFlowTypes";

function entry(uuid: string, username?: string, dbFileName = "db.kdbx"): Entry {
    const fields = [
        new Field({
            name: "Username",
            type: "text",
            value: username ?? "",
            locators: [new Locator({ id: "user", type: "text" })]
        }),
        new Field({
            name: "Password",
            type: "password",
            value: "secret",
            locators: [new Locator({ id: "pw", type: "password" })]
        })
    ];
    if (username === undefined) fields.shift();
    return new Entry({ uuid, database: new Database({ fileName: dbFileName }), fields });
}

function hint(partial: Partial<FlowHint> & { entry?: FlowHintEntry }): FlowHint {
    return {
        expectedStep: 2,
        priorAutoSubmits: [],
        autoSubmitLimitReached: false,
        ...partial
    } as FlowHint;
}

type FlowHintEntry = { uuid: string; dbFileName: string; origin: "chosen" | "filled" };
const remembered: FlowHintEntry = { uuid: "bob", dbFileName: "db.kdbx", origin: "chosen" };
const rememberedAlice: FlowHintEntry = { uuid: "alice", dbFileName: "db.kdbx", origin: "filled" };

// A page-held username the page shows to the user (or a visible prefilled one) and must be obeyed
function held(value: string) {
    return { value, positiveOnly: false };
}

// A value from an input the user cannot see: it can pick an entry but never blocks the normal choice
function hiddenHeld(value: string) {
    return { value, positiveOnly: true };
}

describe("chooseEntryForFlow: remembered entry", () => {
    it("chooses the remembered entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ entry: remembered }), undefined);
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "flow",
            weak: false,
            ambiguous: false
        });
    });

    it("falls through to the username when the remembered entry is not in the list", () => {
        const entries = [entry("alice", "alice"), entry("carol", "carol")];
        const choice = chooseEntryForFlow(
            entries,
            hint({ entry: remembered, username: "carol" }),
            undefined
        );
        expect(choice).toMatchObject({ kind: "entry", reason: "username" });
        expect((choice as any).entry.uuid).toBe("carol");
    });

    it("gives none when the remembered entry is not in the list and there is no username", () => {
        const entries = [entry("alice", "alice")];
        expect(chooseEntryForFlow(entries, hint({ entry: remembered }), undefined)).toEqual({
            kind: "none"
        });
    });

    it("does not choose an entry with the same uuid from another database", () => {
        const entries = [entry("bob", "bob", "other.kdbx")];
        expect(chooseEntryForFlow(entries, hint({ entry: remembered }), undefined)).toEqual({
            kind: "none"
        });
    });

    it("is overridden by a page-held username that conflicts with the remembered entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ entry: remembered }), held("alice"));
        expect(choice).toMatchObject({ kind: "entry", reason: "username" });
        expect((choice as any).entry.uuid).toBe("alice");
    });

    it("is kept when the page-held username matches it weakly", () => {
        const entries = [entry("alice", "alice@example.com"), entry("bob", "bob@example.com")];
        const choice = chooseEntryForFlow(
            entries,
            hint({ entry: { ...remembered, uuid: "alice", origin: "filled" } }),
            held("alice")
        );
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[0],
            reason: "flow",
            weak: false,
            ambiguous: false
        });
    });

    it("is kept when the remembered entry has no username to contradict", () => {
        const entries = [entry("bob")];
        const choice = chooseEntryForFlow(entries, hint({ entry: remembered }), held("alice"));
        expect(choice).toMatchObject({ kind: "entry", reason: "flow" });
    });
});

describe("chooseEntryForFlow: username", () => {
    it("page-held username beats the hinted username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ username: "bob" }), held("alice"));
        expect((choice as any).entry.uuid).toBe("alice");
    });

    it("chooses the one strong match", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ username: " BOB " }), undefined);
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "username",
            weak: false,
            ambiguous: false
        });
    });

    it("picks the first of several strong matches in list order and marks it ambiguous", () => {
        const entries = [
            entry("bob-1", "bob", "a.kdbx"),
            entry("alice", "alice"),
            entry("bob-2", "bob", "b.kdbx")
        ];
        const choice = chooseEntryForFlow(entries, hint({ username: "bob" }), undefined);
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[0],
            reason: "username",
            weak: false,
            ambiguous: true
        });
    });

    it("prefers a strong match over a weak one", () => {
        const entries = [entry("weak", "bob@example.com"), entry("strong", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ username: "bob" }), undefined);
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "username",
            weak: false,
            ambiguous: false
        });
    });

    it("chooses a single weak match and marks it weak", () => {
        const entries = [entry("alice", "alice@example.com"), entry("carol", "carol")];
        const choice = chooseEntryForFlow(entries, hint({ username: "alice" }), undefined);
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[0],
            reason: "username",
            weak: true,
            ambiguous: false
        });
    });

    it("gives noMatch for two weak matches", () => {
        const entries = [entry("a", "bob@one.example"), entry("b", "bob@two.example")];
        expect(chooseEntryForFlow(entries, hint({ username: "bob" }), undefined)).toEqual({
            kind: "noMatch"
        });
    });

    it("gives noMatch when no entry has the username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, hint({ username: "carol" }), undefined)).toEqual({
            kind: "noMatch"
        });
    });

    it("gives none when no entry has a username, so password-only entries keep today's choice", () => {
        const entries = [entry("one"), entry("two")];
        expect(chooseEntryForFlow(entries, hint({ username: "bob" }), undefined)).toEqual({
            kind: "none"
        });
        expect(chooseEntryForFlow(entries, undefined, held("bob"))).toEqual({ kind: "none" });
    });

    it("gives none with no hint and no page-held username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, undefined, undefined)).toEqual({ kind: "none" });
        expect(chooseEntryForFlow(entries, hint({}), held(""))).toEqual({ kind: "none" });
    });

    it("ignores a whitespace-only page-held username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, hint({ username: "bob" }), held("   "))).toMatchObject({
            kind: "entry",
            reason: "username"
        });
    });
});

describe("chooseEntryForFlow: positive-only page-held value", () => {
    it("overrides the remembered entry when it identifies another entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(
            entries,
            hint({ entry: rememberedAlice }),
            hiddenHeld("bob")
        );
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "username",
            weak: false,
            ambiguous: false
        });
    });

    it("keeps the remembered entry when it matches nothing", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(
            entries,
            hint({ entry: rememberedAlice }),
            hiddenHeld("999")
        );
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[0],
            reason: "flow",
            weak: false,
            ambiguous: false
        });
    });

    it("keeps the remembered entry when the value identifies it", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ entry: remembered }), hiddenHeld("bob"));
        expect(choice).toMatchObject({ kind: "entry", reason: "flow" });
        expect((choice as any).entry.uuid).toBe("bob");
    });

    it("overrides the remembered entry with a weak match to another entry", () => {
        const entries = [entry("alice", "alice@example.com"), entry("bob", "bob@example.com")];
        const choice = chooseEntryForFlow(
            entries,
            hint({ entry: remembered }),
            hiddenHeld("alice")
        );
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[0],
            reason: "username",
            weak: true,
            ambiguous: false
        });
    });

    it("chooses the entry it identifies when there is no remembered entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, undefined, hiddenHeld("bob"));
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "username",
            weak: false,
            ambiguous: false
        });
    });

    it("prefers the entry it identifies over the hinted username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ username: "alice" }), hiddenHeld("bob"));
        expect((choice as any).entry.uuid).toBe("bob");
    });

    it("falls through to the hinted username when it matches no entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        const choice = chooseEntryForFlow(entries, hint({ username: "bob" }), hiddenHeld("999"));
        expect(choice).toEqual({
            kind: "entry",
            entry: entries[1],
            reason: "username",
            weak: false,
            ambiguous: false
        });
    });

    it("gives noMatch when the hinted username matches no entry either", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, hint({ username: "carol" }), hiddenHeld("999"))).toEqual(
            {
                kind: "noMatch"
            }
        );
    });

    it("gives none when it matches no entry and there is no hinted username", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, undefined, hiddenHeld("999"))).toEqual({ kind: "none" });
        expect(chooseEntryForFlow(entries, hint({}), hiddenHeld("999"))).toEqual({ kind: "none" });
    });

    it("gives none for a blank value", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, undefined, hiddenHeld("   "))).toEqual({ kind: "none" });
    });

    it("still gives noMatch for a non-positive value that matches no entry", () => {
        const entries = [entry("alice", "alice"), entry("bob", "bob")];
        expect(chooseEntryForFlow(entries, hint({ username: "bob" }), held("999"))).toEqual({
            kind: "noMatch"
        });
    });
});
