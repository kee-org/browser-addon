// C7/C8: classifying a submitted login against the entries already in the database.
import { describe, expect, it } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import type { SubmittedData } from "../common/SubmittedData";
import { classifySubmittedLogin } from "../common/submittedLogin";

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
