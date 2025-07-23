import { describe, expect, it } from "vitest";
import { candidateRows, databaseRows, headingKeyFor, showsParentDomainLine, siteValues } from "../../dialogs/passkeyConsentView";
import type { ContextMessage } from "../../dialogs/passkeyConsentSession";
import { Op, Uv } from "../../passkeys/messages";

const base = {
    kind: "context",
    op: Op.Create,
    origin: "https://login.example.com",
    rpId: "login.example.com",
    idn: false,
    rpNameDisplay: "Example",
    userNameDisplay: "alice",
    userDisplayNameDisplay: "Alice",
    timeoutMs: 120000,
    uv: Uv.Preferred,
    excluded: false,
    databases: [{ index: 0, name: "Main" }],
    existingEntries: []
} as unknown as ContextMessage;

describe("headingKeyFor (11.2)", () => {
    it("create, get and excluded each have their own heading", () => {
        expect(headingKeyFor(base)).toBe("passkey_consent_heading_create");
        expect(headingKeyFor({ ...base, excluded: true })).toBe("passkey_consent_heading_excluded");
        expect(headingKeyFor({ ...base, op: Op.Get, candidates: [] } as unknown as ContextMessage)).toBe("passkey_consent_heading_get");
    });
});

describe("row builders sanitise server and page strings (F-19, SI-9)", () => {
    it("database names are sanitised and only index and name are kept", () => {
        const rows = databaseRows({ ...base, databases: [{ index: 0, name: "Main‮.evil", dbFileName: "/secret/path.kdbx", uuid: "x" } as never] });
        expect(rows).toEqual([{ index: 0, name: "Main.evil" }]);
    });

    it("candidate fields are sanitised, the credential id and entry uuid are dropped", () => {
        const context = {
            ...base,
            op: Op.Get,
            databases: undefined,
            candidates: [
                {
                    index: 1,
                    username: "a‮lice",
                    title: "\u0007Bank",
                    dbName: "Main",
                    groupPath: "Root/Logins",
                    createdAt: "2026-01-02T03:04:05Z",
                    credentialId: "AAAA",
                    entryUuid: "1234"
                }
            ]
        } as unknown as ContextMessage;
        const [row] = candidateRows(context);
        expect(row).toEqual({ index: 1, title: "Bank", username: "alice", dbName: "Main", groupPath: "Root/Logins", created: expect.any(String) });
        expect(Object.keys(row)).not.toContain("credentialId");
        expect(Object.keys(row)).not.toContain("entryUuid");
    });

    it("an unparsable creation date is shown as empty", () => {
        const context = { ...base, op: Op.Get, candidates: [{ index: 0, username: "", title: "", dbName: "", groupPath: "", createdAt: "soon" }] } as unknown as ContextMessage;
        expect(candidateRows(context)[0].created).toBe("");
    });

    it("site-supplied names are sanitised and empty ones are left out", () => {
        const values = siteValues({ ...base, rpNameDisplay: "‫Example", userNameDisplay: "", userDisplayNameDisplay: "A\u0000lice" });
        expect(values).toEqual([
            { field: "site", value: "Example" },
            { field: "displayName", value: "Alice" }
        ]);
    });
});

describe("showsParentDomainLine (11.2)", () => {
    it("F-19: shown only when the RP ID is a parent of the origin host", () => {
        expect(showsParentDomainLine({ ...base, rpId: "example.com", origin: "https://login.example.com" })).toBe(true);
        expect(showsParentDomainLine({ ...base, rpId: "login.example.com", origin: "https://login.example.com" })).toBe(false);
        expect(showsParentDomainLine({ ...base, rpId: "example.com", origin: "not a url" })).toBe(false);
    });
});
