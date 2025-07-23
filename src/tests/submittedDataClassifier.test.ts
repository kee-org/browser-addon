// C7/C8: the background lookup that decides whether a submitted login is already saved, and what
// a pending save offer carries.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import type { SubmittedData } from "../common/SubmittedData";
import {
    classifySubmission,
    FIND_LOGINS_TIMEOUT_MS,
    shouldWithdrawPending,
    updateTargetOf
} from "../background/submittedDataClassifier";

const userField = (value: string) => new Field({ name: "Username", value, type: "text" });
const passField = (value: string) => new Field({ name: "Password", value, type: "password" });

function submitted(fields: Field[], url = "https://example.com/login"): SubmittedData {
    return { url, fields, title: "Login", isPasswordChangeForm: false, isRegistrationForm: false };
}

function entry(username: string, password: string): Entry {
    return new Entry({ fields: [userField(username), passField(password)] } as Partial<Entry>);
}

const SAVED = [entry("alice", "hunter2")];

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("classifySubmission", () => {
    it("open database, credentials already saved: known", async () => {
        const findLogins = vi.fn().mockResolvedValue(SAVED);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("known");
        expect(findLogins).toHaveBeenCalledWith("https://example.com/login");
    });

    it("open database, credentials not saved: new", async () => {
        const findLogins = vi.fn().mockResolvedValue(SAVED);
        const result = await classifySubmission({
            submitted: submitted([userField("bob"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("new");
    });

    it("locked database: no lookup is made (it would show the unlock dialog) and the result is new", async () => {
        const findLogins = vi.fn().mockResolvedValue(SAVED);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: false,
            findLogins
        });
        expect(findLogins).not.toHaveBeenCalled();
        expect(result.kind).toBe("new");
    });

    it("timeout: a lookup that never answers fails open after the timeout", async () => {
        const findLogins = vi.fn(() => new Promise<Entry[]>(() => {}));
        const pending = classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        await vi.advanceTimersByTimeAsync(FIND_LOGINS_TIMEOUT_MS);
        expect((await pending).kind).toBe("new");
    });

    it("the timeout is 2000 ms by default and is not reached early", async () => {
        expect(FIND_LOGINS_TIMEOUT_MS).toBe(2000);
        const findLogins = vi.fn(() => new Promise<Entry[]>(() => {}));
        let settled = false;
        const pending = classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        }).then(r => {
            settled = true;
            return r;
        });
        await vi.advanceTimersByTimeAsync(FIND_LOGINS_TIMEOUT_MS - 1);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect((await pending).kind).toBe("new");
    });

    it("a thrown error fails open", async () => {
        const findLogins = vi.fn().mockRejectedValue(new Error("KeePassRPC went away"));
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("new");
    });

    it("an undefined lookup result fails open", async () => {
        const findLogins = vi.fn().mockResolvedValue(undefined);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("new");
    });

    it("a fast answer clears its timer", async () => {
        const findLogins = vi.fn().mockResolvedValue(SAVED);
        await classifySubmission({
            submitted: submitted([userField("alice"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("masked password: ignored without a lookup, even when the database is open", async () => {
        const findLogins = vi.fn().mockResolvedValue(SAVED);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("********")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("ignore");
        expect(findLogins).not.toHaveBeenCalled();
    });

    it("masked password: ignored when the database is locked too", async () => {
        const findLogins = vi.fn();
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("••••")]),
            databaseIsOpen: false,
            findLogins
        });
        expect(result.kind).toBe("ignore");
        expect(findLogins).not.toHaveBeenCalled();
    });
});

describe("classifySubmission: password changed (C8)", () => {
    it("same username, different saved password: passwordChanged with the matched entry", async () => {
        const saved = entry("alice", "old-pw");
        const findLogins = vi.fn().mockResolvedValue([saved]);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("new-pw")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result).toEqual({ kind: "passwordChanged", target: saved });
    });

    it("masked password with a matching username and a different saved password: ignore, never a change", async () => {
        const findLogins = vi.fn().mockResolvedValue([entry("alice", "old-pw")]);
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("********")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("ignore");
    });

    it("different username with the same password: new, not a change", async () => {
        const findLogins = vi.fn().mockResolvedValue([entry("alice", "hunter2")]);
        const result = await classifySubmission({
            submitted: submitted([userField("bob"), passField("hunter2")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("new");
    });

    it("lookup failure fails open to new, never to a change", async () => {
        const findLogins = vi.fn().mockRejectedValue(new Error("gone"));
        const result = await classifySubmission({
            submitted: submitted([userField("alice"), passField("new-pw")]),
            databaseIsOpen: true,
            findLogins
        });
        expect(result.kind).toBe("new");
    });
});

describe("updateTargetOf", () => {
    it("copies only the uuid, database file name and username label", () => {
        const target = new Entry({
            uuid: "entry-uuid-1",
            title: "Example",
            fields: [userField("alice"), passField("old-secret-pw")],
            database: { fileName: "passwords.kdbx" }
        } as Partial<Entry>);
        const copied = updateTargetOf(target);
        expect(copied).toEqual({ uuid: "entry-uuid-1", dbFileName: "passwords.kdbx", label: "alice" });
        expect(JSON.stringify(copied)).not.toContain("old-secret-pw");
    });

    it("falls back to the title when the entry has no username", () => {
        const target = new Entry({
            uuid: "entry-uuid-2",
            title: "Example",
            fields: [passField("old-pw")],
            database: { fileName: "passwords.kdbx" }
        } as Partial<Entry>);
        expect(updateTargetOf(target).label).toBe("Example");
    });
});

describe("shouldWithdrawPending with an update offer (C8)", () => {
    const updateOffer = {
        ...submitted([userField("alice"), passField("new-pw")], "https://example.com/login"),
        updateTarget: { uuid: "entry-uuid-1", dbFileName: "passwords.kdbx", label: "alice" }
    };

    it("the corrected login the user completes with Kee-filled credentials withdraws it", () => {
        expect(shouldWithdrawPending(updateOffer, { url: "https://example.com/login", username: "alice" })).toBe(true);
    });

    it("a login for a different username does not withdraw it", () => {
        expect(shouldWithdrawPending(updateOffer, { url: "https://example.com/login", username: "bob" })).toBe(false);
    });
});

describe("shouldWithdrawPending", () => {
    const pending = submitted([userField("Alice"), passField("wrong-pw")], "https://example.com/login");

    it("same site and same username (case and whitespace ignored): withdraw", () => {
        expect(shouldWithdrawPending(pending, { url: "https://example.com/other", username: " alice " })).toBe(true);
    });

    it("same site, different username: keep", () => {
        expect(shouldWithdrawPending(pending, { url: "https://example.com/login", username: "bob" })).toBe(false);
    });

    it("different site: keep, even with the same username", () => {
        expect(shouldWithdrawPending(pending, { url: "https://evil.example.org/login", username: "alice" })).toBe(false);
    });

    it("subdomain of the same registrable domain counts as the same site", () => {
        expect(shouldWithdrawPending(pending, { url: "https://id.example.com/", username: "alice" })).toBe(true);
    });

    it("no username on the filled side: compare by site only", () => {
        expect(shouldWithdrawPending(pending, { url: "https://example.com/login" })).toBe(true);
    });

    it("no username on the pending side: compare by site only", () => {
        const noUser = submitted([passField("wrong-pw")], "https://example.com/login");
        expect(shouldWithdrawPending(noUser, { url: "https://example.com/login", username: "alice" })).toBe(true);
    });
});
