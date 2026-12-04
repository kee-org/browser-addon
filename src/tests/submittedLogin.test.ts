// C7/C8: classifying a submitted login against the entries already in the database.
import { describe, expect, it } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import type { SubmittedData } from "../common/SubmittedData";
import {
    classifySubmittedLogin,
    usernameOf,
    withCarriedUsername,
    withSubmittedSteps
} from "../common/submittedLogin";

const userField = (value: string) => new Field({ name: "Username", value, type: "text" });
const passField = (value: string) => new Field({ name: "Password", value, type: "password" });

function submitted(fields: Field[]): SubmittedData {
    return {
        url: "https://example.com/login",
        fields,
        title: "Login",
        isPasswordChangeForm: false,
        isRegistrationForm: false
    };
}

function entry(username: string | null, password: string | null): Entry {
    const fields: Field[] = [];
    if (username !== null) fields.push(userField(username));
    if (password !== null) fields.push(passField(password));
    return new Entry({ fields } as Partial<Entry>);
}

describe("classifySubmittedLogin", () => {
    it("known: same username and exactly the same password exist", () => {
        const sd = submitted([userField("alice"), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("known");
    });

    it("known: usernames compare trimmed and case-insensitively", () => {
        const sd = submitted([userField("  Alice "), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("known");
    });

    it("known: any one matching candidate is enough", () => {
        const sd = submitted([userField("alice"), passField("hunter2")]);
        const candidates = [entry("bob", "hunter2"), entry("alice", "other"), entry("alice", "hunter2")];
        expect(classifySubmittedLogin(sd, candidates).kind).toBe("known");
    });

    it("new: a different username with the same password is a new account", () => {
        const sd = submitted([userField("bob"), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
    });

    it("passwordChanged: the same username with a different password", () => {
        const sd = submitted([userField("alice"), passField("new-pw")]);
        const existingEntry = entry("alice", "hunter2");
        const result = classifySubmittedLogin(sd, [existingEntry]);
        expect(result.kind).toBe("passwordChanged");
        expect(result).toEqual({ kind: "passwordChanged", target: existingEntry });
    });

    it("passwordChanged: username matching ignores case and whitespace", () => {
        const sd = submitted([userField(" ALICE "), passField("new-pw")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("passwordChanged");
    });

    it("passwordChanged: password comparison for the change is exact (case and whitespace matter)", () => {
        const sd = submitted([userField("alice"), passField("Hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("passwordChanged");
        const sd2 = submitted([userField("alice"), passField("hunter2 ")]);
        expect(classifySubmittedLogin(sd2, [entry("alice", "hunter2")]).kind).toBe("passwordChanged");
    });

    it("known takes precedence over passwordChanged when another candidate matches exactly", () => {
        const sd = submitted([userField("alice"), passField("hunter2")]);
        const candidates = [entry("alice", "old-pw"), entry("alice", "hunter2")];
        expect(classifySubmittedLogin(sd, candidates).kind).toBe("known");
    });

    it("new: several candidates with the same username but different passwords are ambiguous", () => {
        const sd = submitted([userField("alice"), passField("new-pw")]);
        const candidates = [entry("alice", "old-1"), entry("alice", "old-2")];
        expect(classifySubmittedLogin(sd, candidates).kind).toBe("new");
    });

    it("new: several candidates with the same username and the same old password are not exactly one", () => {
        const sd = submitted([userField("alice"), passField("new-pw")]);
        const candidates = [entry("alice", "old-pw"), entry("alice", "old-pw")];
        expect(classifySubmittedLogin(sd, candidates).kind).toBe("new");
    });

    it("passwordChanged: other candidates for the same username without a password do not count", () => {
        const sd = submitted([userField("alice"), passField("new-pw")]);
        const withEmpty = entry("alice", "");
        const target = entry("alice", "old-pw");
        expect(classifySubmittedLogin(sd, [withEmpty, target])).toEqual({
            kind: "passwordChanged",
            target
        });
        expect(classifySubmittedLogin(sd, [entry("alice", null), target]).kind).toBe("passwordChanged");
    });

    it("new: a different username with a different password is a new account, not a change", () => {
        const sd = submitted([userField("bob"), passField("new-pw")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
    });

    it("new: a submitted password with no username is never a password change", () => {
        const sd = submitted([passField("new-pw")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
        expect(classifySubmittedLogin(sd, [entry("", "hunter2")]).kind).toBe("new");
    });

    it("new: a candidate whose only match is a username with no password is not a change", () => {
        const sd = submitted([userField("alice"), passField("new-pw")]);
        expect(classifySubmittedLogin(sd, [entry("alice", null)]).kind).toBe("new");
    });

    it("new: a different username with the same password", () => {
        const sd = submitted([userField("bob"), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
    });

    it("ignore: a masked submitted password is never a passwordChanged offer", () => {
        const sd = submitted([userField("alice"), passField("••••••••")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("ignore");
        const sd2 = submitted([userField("alice"), passField("********")]);
        expect(classifySubmittedLogin(sd2, [entry("alice", "hunter2")]).kind).toBe("ignore");
    });

    it("new: no candidates", () => {
        const sd = submitted([userField("alice"), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, []).kind).toBe("new");
    });

    it("new: candidates without a password field cannot match", () => {
        const sd = submitted([userField("alice"), passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", null)]).kind).toBe("new");
    });

    it("new: a candidate with an empty password cannot match a submitted empty password", () => {
        const sd = submitted([userField("alice"), passField("")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "")]).kind).toBe("new");
    });

    it("new: an empty submitted password is never a change", () => {
        const sd = submitted([userField("alice"), passField("")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
    });

    it("known: a form without a username field matches a candidate with no username", () => {
        const sd = submitted([passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry(null, "hunter2")]).kind).toBe("known");
        expect(classifySubmittedLogin(sd, [entry("", "hunter2")]).kind).toBe("known");
    });

    it("new: a form without a username field does not match a candidate that has a username", () => {
        const sd = submitted([passField("hunter2")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "hunter2")]).kind).toBe("new");
    });

    it("ignore: a masked password is never offered, even when a candidate has the same mask", () => {
        const sd = submitted([userField("alice"), passField("••••••••")]);
        expect(classifySubmittedLogin(sd, [entry("alice", "••••••••")]).kind).toBe("ignore");
        expect(classifySubmittedLogin(sd, []).kind).toBe("ignore");
    });

    it("a password that merely contains mask characters is not treated as masked", () => {
        const sd = submitted([userField("alice"), passField("pa*ss")]);
        expect(classifySubmittedLogin(sd, []).kind).toBe("new");
    });
});

describe("withCarriedUsername", () => {
    const carried = {
        value: "alice",
        step: 1,
        site: "login.example.com",
        locator: { id: "user", name: "username", type: "email", autocomplete: ["username"] }
    };

    it("puts the carried username first, then the password", () => {
        const sd = submitted([passField("hunter2")]);
        const merged = withCarriedUsername(sd, carried);
        expect(merged.fields.map(f => f.type)).toEqual(["text", "password"]);
        expect(usernameOf(merged.fields)).toBe("alice");
        expect(merged.fields[1].value).toBe("hunter2");
    });

    it("builds the username field with the carried locator", () => {
        const merged = withCarriedUsername(submitted([passField("hunter2")]), carried);
        const username = merged.fields[0];
        expect(username.name).toBe("Username");
        expect(username.locators).toHaveLength(1);
        expect(username.locators[0]).toMatchObject({
            id: "user",
            name: "username",
            type: "email",
            autocompleteValues: ["username"]
        });
    });

    it("defaults the locator type to text when the summary has none", () => {
        const merged = withCarriedUsername(submitted([passField("hunter2")]), {
            value: "alice",
            step: 1,
            site: "login.example.com"
        });
        expect(merged.fields[0].locators[0]).toMatchObject({ id: "", name: "", type: "text" });
    });

    it("records where the username came from", () => {
        const merged = withCarriedUsername(submitted([passField("hunter2")]), carried);
        expect(merged.usernameCarriedFrom).toEqual({ site: "login.example.com", step: 1 });
    });

    it("drops an empty text field so only the carried username is a text field", () => {
        const sd = submitted([userField(""), passField("hunter2")]);
        const merged = withCarriedUsername(sd, carried);
        expect(merged.fields.filter(f => f.type === "text")).toHaveLength(1);
        expect(usernameOf(merged.fields)).toBe("alice");
    });

    it("does not mutate the input", () => {
        const sd = submitted([passField("hunter2")]);
        const before = JSON.stringify(sd);
        const merged = withCarriedUsername(sd, carried);
        expect(JSON.stringify(sd)).toBe(before);
        expect(sd.fields).toHaveLength(1);
        expect(sd.usernameCarriedFrom).toBeUndefined();
        expect(merged).not.toBe(sd);
        expect(merged.fields).not.toBe(sd.fields);
    });

    it("keeps the other submitted fields after the password", () => {
        const other = new Field({ name: "Remember me", type: "boolean", value: "KEEFOX_CHECKED_FLAG_TRUE" });
        const merged = withCarriedUsername(submitted([passField("hunter2"), other]), carried);
        expect(merged.fields.map(f => f.type)).toEqual(["text", "password", "boolean"]);
    });
});

describe("classifySubmittedLogin on merged data", () => {
    const carried = { value: "bob", step: 1, site: "example.com" };
    const merge = (password: string) =>
        withCarriedUsername(submitted([passField(password)]), carried);

    it("new: no entries exist for the carried username", () => {
        expect(classifySubmittedLogin(merge("pw1"), []).kind).toBe("new");
    });

    it("known: the carried username and password already exist", () => {
        const sd = merge("pw1");
        expect(classifySubmittedLogin(sd, [entry("bob", "pw1")]).kind).toBe("known");
    });

    it("passwordChanged targets the carried account, not the one with the same password", () => {
        const alice = entry("alice", "pw1");
        const bob = entry("bob", "pw2");
        const result = classifySubmittedLogin(merge("pw1"), [alice, bob]);
        expect(result).toEqual({ kind: "passwordChanged", target: bob });
    });
});

describe("withSubmittedSteps", () => {
    const merged = () =>
        withCarriedUsername(submitted([passField("hunter2")]), {
            value: "alice",
            step: 1,
            site: "login.example.com"
        });

    it("gives the carried username its step and the other fields the current step", () => {
        const result = withSubmittedSteps(merged(), 1, 2);
        expect(result.fields.map(f => f.step)).toEqual([1, 2]);
        expect(usernameOf(result.fields)).toBe("alice");
        expect(result.fields[1].value).toBe("hunter2");
    });

    it("stamps every field after the username with the current step", () => {
        const sd = withCarriedUsername(
            submitted([passField("hunter2"), new Field({ name: "Code", value: "9", type: "text" })]),
            { value: "alice", step: 1, site: "login.example.com" }
        );
        const result = withSubmittedSteps(sd, 1, 3);
        expect(result.fields.map(f => f.step)).toEqual([1, 3, 3]);
    });

    it("stamps no steps when the current step is not later than the username's step", () => {
        expect(withSubmittedSteps(merged(), 2, 2).fields.map(f => f.step)).toEqual([undefined, undefined]);
        expect(withSubmittedSteps(merged(), 2, 1).fields.map(f => f.step)).toEqual([undefined, undefined]);
    });

    it("keeps the other submitted data", () => {
        const result = withSubmittedSteps(merged(), 1, 2);
        expect(result.url).toBe("https://example.com/login");
        expect(result.usernameCarriedFrom).toEqual({ site: "login.example.com", step: 1 });
    });

    it("returns a copy and does not mutate its input", () => {
        const input = merged();
        const result = withSubmittedSteps(input, 1, 2);
        expect(result).not.toBe(input);
        expect(result.fields).not.toBe(input.fields);
        expect(input.fields.every(f => f.step === undefined)).toBe(true);
    });
});
