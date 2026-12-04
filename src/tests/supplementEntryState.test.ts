import { describe, expect, it } from "vitest";
import {
    supplementEntryState,
    supplementExistingEntry,
    withStandardFields
} from "../popup/supplementEntryState";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { SaveState } from "../common/SaveState";

const saveStateWith = (submittedTitle: string | undefined): SaveState =>
    ({
        submittedData: {
            url: "https://github.com/session",
            title: submittedTitle,
            fields: [{ name: "Username", value: "alice", type: "text" }]
        }
    } as unknown as SaveState);

const existing = (title: string) =>
    new Entry({
        title,
        URLs: ["https://github.com/"],
        fields: [
            new Field({ name: "Username", type: "text", value: "old" }),
            new Field({ name: "Password", type: "password", value: "pw" })
        ]
    });

describe("supplementEntryState (new entries)", () => {
    it("takes the page title from the submitted data", () => {
        const result = supplementEntryState(existing("ignored"), saveStateWith("Sign in · GitHub"));
        expect(result.title).toBe("Sign in · GitHub");
    });
});

describe("supplementExistingEntry", () => {
    it("keeps the existing entry's title rather than the page title", () => {
        const result = supplementExistingEntry(
            existing("GitHub"),
            saveStateWith("Sign in to GitHub · GitHub")
        );
        expect(result.title).toBe("GitHub");
        expect(result.URLs).toEqual(["https://github.com/session"]);
    });

    it("falls back to the page title when the existing entry has no title", () => {
        const result = supplementExistingEntry(existing(""), saveStateWith("Sign in"));
        expect(result.title).toBe("Sign in");
    });

    it("keeps the existing title when there is no submitted data", () => {
        const result = supplementExistingEntry(existing("GitHub"), {} as SaveState);
        expect(result.title).toBe("GitHub");
    });

    it("does not mutate its inputs", () => {
        const entry = existing("GitHub");
        const saveState = saveStateWith("Sign in");
        const entryBefore = JSON.stringify(entry);
        const saveBefore = JSON.stringify(saveState);
        supplementExistingEntry(entry, saveState, ["https://github.com/"]);
        expect(JSON.stringify(entry)).toBe(entryBefore);
        expect(JSON.stringify(saveState)).toBe(saveBefore);
    });
});

const usernameField = (value = "me") =>
    new Field({ name: "Username", type: "text", value, locators: [new Locator({ type: "text" })] });
const passwordField = (value = "pw") =>
    new Field({ name: "Password", type: "password", value, locators: [new Locator({ type: "password" })] });

describe("withStandardFields", () => {
    it("adds an empty Password after a username-only entry's username", () => {
        const result = withStandardFields([usernameField()]);
        expect(result.map(f => f.name)).toEqual(["Username", "Password"]);
        expect(result[1].type).toBe("password");
        expect(result[1].value).toBe("");
    });

    it("adds an empty Username at index 0 and keeps the password after it", () => {
        const pw = passwordField("secret");
        const result = withStandardFields([pw]);
        expect(result.map(f => f.name)).toEqual(["Username", "Password"]);
        expect(result[0].type).toBe("text");
        expect(result[0].value).toBe("");
        expect(result[1].value).toBe("secret");
    });

    it("adds both fields to an entry with neither", () => {
        const result = withStandardFields([]);
        expect(result.map(f => f.type)).toEqual(["text", "password"]);
        expect(result.map(f => f.name)).toEqual(["Username", "Password"]);
    });

    it("puts the username and password first when the only text field is not a username", () => {
        const customer = new Field({ name: "Customer number", type: "text", value: "42" });
        const result = withStandardFields([customer]);
        expect(result.map(f => f.name)).toEqual(["Username", "Password", "Customer number"]);
        expect(result[2].value).toBe("42");
    });

    it("keeps the other text field after the username when a password is present", () => {
        const customer = new Field({ name: "Customer number", type: "text", value: "42" });
        const result = withStandardFields([customer, passwordField()]);
        expect(result.map(f => f.name)).toEqual(["Username", "Customer number", "Password"]);
    });

    it("returns an unchanged list when both fields are present", () => {
        const fields = [usernameField("alice"), passwordField("secret")];
        const result = withStandardFields(fields);
        expect(result).toEqual(fields);
        expect(result.filter(f => f.type === "password")).toHaveLength(1);
    });

    it("does not mutate the input array", () => {
        const fields = [usernameField()];
        withStandardFields(fields);
        expect(fields).toHaveLength(1);
        expect(fields[0].name).toBe("Username");
    });
});

describe("supplementExistingEntry with missing standard fields", () => {
    const usernameOnly = new Entry({
        uuid: "u1",
        title: "Example",
        URLs: ["https://example.com/"],
        fields: [usernameField("me")]
    });

    it("offers a password field when editing a username-only entry", () => {
        const edited = supplementExistingEntry(usernameOnly, new SaveState(), usernameOnly.URLs);
        const password = edited.fields.find(f => f.type === "password");
        expect(password).toBeDefined();
        expect(password.value).toBe("");
        expect(edited.fields[0].name).toBe("Username");
    });

    it("puts a submitted password into the inserted password field", () => {
        const saveState = {
            submittedData: {
                url: "https://example.com/login",
                title: "Sign in",
                fields: [
                    { name: "Username", value: "me", type: "text", locators: [{ type: "text" }] },
                    { name: "Password", value: "newpass", type: "password", locators: [{ type: "password" }] }
                ]
            }
        } as unknown as SaveState;
        const edited = supplementExistingEntry(usernameOnly, saveState);
        const passwords = edited.fields.filter(f => f.type === "password");
        expect(passwords).toHaveLength(1);
        expect(passwords[0].value).toBe("newpass");
        expect(edited.fields[0].name).toBe("Username");
    });

    it("does not add duplicate fields to an entry that already has both", () => {
        const both = new Entry({
            title: "GitHub",
            URLs: ["https://github.com/"],
            fields: [usernameField("alice"), passwordField("secret")]
        });
        const edited = supplementExistingEntry(both, new SaveState(), both.URLs);
        expect(edited.fields.map(f => f.name)).toEqual(["Username", "Password"]);
        expect(edited.fields[1].value).toBe("secret");
    });
});

describe("saving DTOs for entries with inserted empty fields", () => {
    it("writes an empty Password for a username-only entry, with no username omitted", () => {
        const entry = new Entry({ title: "Example", fields: withStandardFields([usernameField("me")]) });
        const dto = Entry.toKPRPCEntryDTO2(entry);
        expect(dto.fields.map(f => [f.valuePath, f.value])).toEqual([
            ["UserName", "me"],
            ["Password", ""]
        ]);
    });

    it("writes the password and no username for a password-only entry", () => {
        const entry = new Entry({ title: "Example", fields: withStandardFields([passwordField("secret")]) });
        const dto = Entry.toKPRPCEntryDTO2(entry);
        expect(dto.fields.map(f => [f.valuePath, f.value])).toEqual([["Password", "secret"]]);
    });

    it("writes an entry with both fields once each, in order", () => {
        const entry = new Entry({ title: "GitHub", fields: withStandardFields([usernameField("alice"), passwordField("secret")]) });
        const dto = Entry.toKPRPCEntryDTO2(entry);
        expect(dto.fields.map(f => [f.valuePath, f.value])).toEqual([
            ["UserName", "alice"],
            ["Password", "secret"]
        ]);
    });
});

describe("sign-in steps when saving", () => {
    const stepped = (name: string, type: string, value: string, step: number | undefined, id: string) =>
        new Field({ name, type, value, step, locators: [new Locator({ id, type })] } as Partial<Field>);

    const submittedWithSteps = () =>
        ({
            submittedData: {
                url: "https://example.com/login",
                title: "Sign in",
                fields: [
                    stepped("Username", "text", "alice", 1, "user"),
                    stepped("Password", "password", "secret", 2, "pass")
                ]
            }
        }) as unknown as SaveState;

    const newEntryTemplate = () => new Entry({ title: "", fields: [] });

    it("a new entry keeps the submitted steps when asked to", () => {
        const result = supplementEntryState(newEntryTemplate(), submittedWithSteps(), undefined, {
            keepSubmittedSteps: true
        });
        expect(result.fields.map(f => [f.type, f.step])).toEqual([
            ["text", 1],
            ["password", 2]
        ]);
    });

    it("a new entry drops the submitted steps by default", () => {
        const result = supplementEntryState(newEntryTemplate(), submittedWithSteps());
        expect(result.fields.every(f => f.step === undefined)).toBe(true);
    });

    it("a new entry drops the submitted steps when keepSubmittedSteps is false", () => {
        const result = supplementEntryState(newEntryTemplate(), submittedWithSteps(), undefined, {
            keepSubmittedSteps: false
        });
        expect(result.fields.every(f => f.step === undefined)).toBe(true);
    });

    it("an existing entry keeps its stored step and does not take the submitted one", () => {
        const stored = new Entry({
            title: "Example",
            URLs: ["https://example.com/"],
            fields: [
                stepped("Username", "text", "old", 3, "user"),
                stepped("Password", "password", "pw", 3, "pass")
            ]
        });
        const result = supplementExistingEntry(stored, submittedWithSteps());
        expect(result.fields.map(f => [f.type, f.value, f.step])).toEqual([
            ["text", "alice", 3],
            ["password", "secret", 3]
        ]);
    });

    it("an existing entry gives a submitted field that matched nothing no step", () => {
        // A boolean field has no stored counterpart, so it is a new field and cannot take a stored step.
        const stored = new Entry({
            title: "Example",
            URLs: ["https://example.com/"],
            fields: [stepped("Username", "text", "old", 3, "user")]
        });
        const saveState = {
            submittedData: {
                url: "https://example.com/login",
                title: "Sign in",
                fields: [stepped("Remember me", "boolean", "KEEFOX_CHECKED_FLAG_TRUE", 2, "remember")]
            }
        } as unknown as SaveState;
        const result = supplementExistingEntry(stored, saveState);
        const remember = result.fields.find(f => f.name === "Remember me");
        expect(remember).toBeDefined();
        expect(remember.step).toBeUndefined();
    });
});

