import { describe, expect, it } from "vitest";
import {
    candidateRows,
    databaseRows,
    errorMessageKeyFor,
    groupsOfDatabase,
    headingKeyFor,
    initialSaveTo,
    savePayloadFor,
    saveSourceOf,
    selectDatabase,
    selectExisting,
    selectGroup,
    selectMode,
    showsParentDomainLine,
    siteValues,
    type SaveSource,
    type SaveTo
} from "../../dialogs/passkeyConsentView";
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
    it("database names are sanitised and only index, name and default group are kept", () => {
        const rows = databaseRows({ ...base, databases: [{ index: 0, name: "Main‮.evil", dbFileName: "/secret/path.kdbx", uuid: "x" } as never] });
        expect(rows).toEqual([{ index: 0, name: "Main.evil", defaultGroupIndex: -1 }]);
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

describe("Option B: errorMessageKeyFor (the error phase text)", () => {
    it("Option B: PASSKEY_SIGNATURE_INVALID shows the signature message", () => {
        expect(errorMessageKeyFor("PASSKEY_SIGNATURE_INVALID")).toBe("passkey_consent_error_signature");
    });

    it("Option B: every other code, and no code, shows the generic message", () => {
        for (const code of ["PASSKEY_INTERNAL", "PASSKEY_NOT_FOUND", "PASSKEY_DB_LOCKED", "signature", null]) {
            expect(errorMessageKeyFor(code)).toBe("passkey_consent_error");
        }
    });
});

// ---- create: the "Save to" rules (F2) -----------------------------------------------------------

// Two databases. Main has root (0) and Main/Work (1), so its default is the root. Work has root (2) and
// Work/Archive (3), and its MRU group is Work/Archive (3).
const SAVE_CONTEXT = {
    ...base,
    databases: [
        { index: 0, name: "Main", defaultGroupIndex: 0 },
        { index: 1, name: "Work", defaultGroupIndex: 3 }
    ],
    groups: [
        { index: 0, dbIndex: 0, path: "Root" },
        { index: 1, dbIndex: 0, path: "Root / Work" },
        { index: 2, dbIndex: 1, path: "Root" },
        { index: 3, dbIndex: 1, path: "Root / Archive" }
    ],
    existingEntries: [
        { index: 0, title: "Example", username: "bob", dbIndex: 0 },
        { index: 1, title: "Example 2", username: "alice", dbIndex: 1 }
    ],
    defaultExistingIndex: -1
} as unknown as ContextMessage;

const sourceOf = (overrides: Partial<ContextMessage> = {}): SaveSource => saveSourceOf({ ...SAVE_CONTEXT, ...overrides });

describe("saveSourceOf (F2: the dialog only gets indices, names and paths)", () => {
    it("sanitises names and paths and keeps only the fields the dialog shows", () => {
        const source = saveSourceOf({
            ...SAVE_CONTEXT,
            databases: [{ index: 0, name: "Ma\u202Ein", defaultGroupIndex: 0 }]
        } as unknown as Partial<ContextMessage>);
        expect(source.databases).toEqual([{ index: 0, name: "Main", defaultGroupIndex: 0 }]);
        expect(Object.keys(source.existing[0]).sort()).toEqual(["dbIndex", "index", "title", "username"]);
    });

    it("an absent list is treated as empty", () => {
        const source = saveSourceOf({ ...base, groups: undefined } as unknown as Partial<ContextMessage>);
        expect(source.groups).toEqual([]);
        expect(source.defaultExistingIndex).toBe(-1);
    });
});

describe("groupsOfDatabase", () => {
    it("lists only the groups of the database, in the order given", () => {
        expect(groupsOfDatabase(sourceOf(), 1).map(g => g.index)).toEqual([2, 3]);
        expect(groupsOfDatabase(sourceOf(), 5)).toEqual([]);
    });
});

describe("initialSaveTo (F2 default selection)", () => {
    it("new entry in the first database, at its default group, when no existing entry matches", () => {
        expect(initialSaveTo(sourceOf())).toEqual({ mode: "new", dbIndex: 0, groupIndex: 0, existingIndex: 0 });
    });

    it("the default existing entry is selected and the mode is existing when exactly one matches", () => {
        expect(initialSaveTo(sourceOf({ defaultExistingIndex: 1 }))).toEqual({ mode: "existing", dbIndex: 0, groupIndex: 0, existingIndex: 1 });
    });

    it("the first existing entry is highlighted when there is no default", () => {
        expect(initialSaveTo(sourceOf({ defaultExistingIndex: -1 })).existingIndex).toBe(0);
    });

    it("with no existing entries, the existing choice is absent and the mode stays new", () => {
        const state = initialSaveTo(sourceOf({ existingEntries: [], defaultExistingIndex: -1 } as unknown as Partial<ContextMessage>));
        expect(state.mode).toBe("new");
        expect(state.existingIndex).toBeNull();
        expect(selectMode(sourceOf({ existingEntries: [] } as unknown as Partial<ContextMessage>), state, "existing")).toBeNull();
    });

    it("the database's MRU group (its default) is used, and a database with no groups has no group", () => {
        const noGroups = sourceOf({ groups: [], databases: [{ index: 0, name: "Empty", defaultGroupIndex: -1 }] } as unknown as Partial<ContextMessage>);
        expect(initialSaveTo(noGroups).groupIndex).toBeNull();
        expect(initialSaveTo(sourceOf({ databases: [{ index: 0, name: "Main", defaultGroupIndex: 1 }] } as unknown as Partial<ContextMessage>)).groupIndex).toBe(1);
    });

    it("a default group that is not in the chosen database falls back to that database's first group", () => {
        // Index 3 belongs to database 1, so for database 0 the first of its own groups (0) is used.
        expect(initialSaveTo(sourceOf({ databases: [{ index: 0, name: "Main", defaultGroupIndex: 3 }] } as unknown as Partial<ContextMessage>)).groupIndex).toBe(0);
    });

    it("with no databases, nothing is chosen for a new entry", () => {
        const state = initialSaveTo(sourceOf({ databases: [], groups: [] } as unknown as Partial<ContextMessage>));
        expect(state.dbIndex).toBeNull();
        expect(savePayloadFor(sourceOf({ databases: [], groups: [] } as unknown as Partial<ContextMessage>), state)).toBeNull();
    });
});

describe("changing the database resets the group (F2)", () => {
    it("choosing another database selects that database's default group, not the old group", () => {
        const source = sourceOf();
        const inMain: SaveTo = { ...initialSaveTo(source), groupIndex: 1 };
        const inWork = selectDatabase(source, inMain, 1);
        expect(inWork).toEqual({ mode: "new", dbIndex: 1, groupIndex: 3, existingIndex: 0 });
    });

    it("a database that does not exist is refused", () => {
        expect(selectDatabase(sourceOf(), initialSaveTo(sourceOf()), 9)).toBeNull();
    });

    it("a group must belong to the chosen database", () => {
        const source = sourceOf();
        const state = initialSaveTo(source);
        expect(selectGroup(source, state, 1)?.groupIndex).toBe(1);
        expect(selectGroup(source, state, 2)).toBeNull();
        expect(selectGroup(source, state, 9)).toBeNull();
    });

    it("choosing an existing entry switches the mode, and an unknown one is refused", () => {
        const source = sourceOf();
        const state = initialSaveTo(source);
        expect(selectExisting(source, state, 1)).toMatchObject({ mode: "existing", existingIndex: 1 });
        expect(selectExisting(source, state, 7)).toBeNull();
    });
});

describe("savePayloadFor (the selection the dialog sends on approve)", () => {
    it("new entry sends the database and the flat group index, with no uuid", () => {
        const source = sourceOf();
        const payload = savePayloadFor(source, selectDatabase(source, initialSaveTo(source), 1) as SaveTo);
        expect(payload).toEqual({ mode: "new", dbIndex: 1, groupIndex: 3 });
        expect(JSON.stringify(payload)).not.toMatch(/uuid|groupUuid/i);
    });

    it("a database with no groups omits groupIndex", () => {
        const source = sourceOf({
            databases: [{ index: 0, name: "Main", defaultGroupIndex: -1 }],
            groups: [],
            existingEntries: []
        } as unknown as Partial<ContextMessage>);
        expect(savePayloadFor(source, initialSaveTo(source))).toEqual({ mode: "new", dbIndex: 0 });
    });

    it("existing entry sends only the existing index", () => {
        const source = sourceOf();
        expect(savePayloadFor(source, selectExisting(source, initialSaveTo(source), 1) as SaveTo)).toEqual({ mode: "existing", existingIndex: 1 });
    });

    it("an incomplete choice is refused: a group that is missing or belongs to another database", () => {
        const source = sourceOf();
        expect(savePayloadFor(source, { ...initialSaveTo(source), groupIndex: null })).toBeNull();
        expect(savePayloadFor(source, { ...initialSaveTo(source), groupIndex: 2 })).toBeNull();
    });

    it("an existing choice with no entry is refused", () => {
        const source = sourceOf();
        expect(savePayloadFor(source, { mode: "existing", dbIndex: 0, groupIndex: 0, existingIndex: null })).toBeNull();
        expect(savePayloadFor(source, { mode: "existing", dbIndex: 0, groupIndex: 0, existingIndex: 5 })).toBeNull();
    });
});
