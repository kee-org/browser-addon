import { afterEach, describe, expect, it, vi } from "vitest";
import { Entry } from "../../common/model/Entry";
import { EntrySummary } from "../../common/model/EntrySummary";
import { Field } from "../../common/model/Field";
import { Locator } from "../../common/model/Locator";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { DatabaseSummaryDto2, EntryDto2, FieldDto, FieldDto2 } from "../../common/model/KPRPCDTOs";
import { KeeLog } from "../../common/Logger";
import findEntriesJson from "./fixtures/findEntries-v2.json";

// Fixture shapes mirror the Jayrock-serialised DTOs (see fixtures/*.json).
const entries = findEntriesJson as unknown as EntryDto2[];
const byTitle = (title: string) => {
    const dto = entries.find(e => e.title === title);
    if (!dto) throw new Error(`No fixture entry titled "${title}"`);
    return dto;
};
const dbSummary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
    entries[0].db as unknown as DatabaseSummaryDto2
);
const readEntry = (title: string) => Entry.fromKPRPCEntryDTO2(byTitle(title), dbSummary);

describe("Entry.fromKPRPCEntryDTO2 (v2 read)", () => {
    it("maps urls, title, uniqueID and parent group", () => {
        const entry = readEntry("Example login");
        expect(entry.URLs).toEqual(["https://login.example.com/"]);
        expect(entry.title).toBe("Example login");
        expect(entry.uuid).toBe("ZW50cnktZGVmYXVsdC0wMDE=");
        expect(entry.parentGroup.title).toBe("Personal");
        expect(entry.database.fileName).toBe("personal.kdbx");
    });

    it("puts the username first and the password second", () => {
        const entry = readEntry("Example login");
        expect(entry.fields.map(f => f.type)).toEqual(["text", "password"]);
        expect(Entry.getUsernameField(entry).value).toBe("alice");
        expect(Entry.getPasswordField(entry).value).toBe("correct horse");
    });

    it("uses resolvedValue as the value of a placeholder field", () => {
        const entry = readEntry("Placeholder and page 2 field");
        const recovery = entry.fields.find(f => f.name === "Recovery code");
        expect(recovery.value).toBe("hunter2");
        expect(recovery.value).not.toBe("{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}");
    });

    it("keeps a v1-style heuristic username and password with empty id and name", () => {
        const entry = readEntry("Example login");
        const [username, password] = entry.fields;
        expect(username.locators[0].id).toBe("");
        expect(username.locators[0].name).toBe("");
        expect(username.locators[0].type).toBe("text");
        expect(password.locators[0].id).toBe("");
        expect(password.locators[0].name).toBe("");
        expect(password.locators[0].type).toBe("password");
    });

    it("maps a custom matcher's id, name and type onto the locator", () => {
        const field = readEntry("Custom query matcher").fields.find(f => f.name === "Account number");
        expect(field.value).toBe("ACC-0042");
        expect(field.locators[0].id).toBe("acct-no");
        expect(field.locators[0].name).toBe("");
        expect(field.locators[0].type).toBe("text");
    });

    it("T2.2: maps matcher queries[0] onto Locator.query, and labels and autocompleteValues in full", () => {
        const field = readEntry("Custom query matcher").fields.find(f => f.name === "Account number");
        expect(field.locators[0].query).toBe("input[data-testid='acct']");
        expect(field.locators[0].labels).toEqual(["Account number"]);
        expect(field.locators[0].autocompleteValues).toEqual([]);
    });

    it("names an unnamed username 'Username' and an unnamed password 'Password'", () => {
        const entry = readEntry("Example login");
        expect(entry.fields[0].name).toBe("Username");
        expect(entry.fields[1].name).toBe("Password");
    });

    it("T1.5: a missing or empty name on a UserName/Password field becomes the canonical name", () => {
        const base = byTitle("Example login");
        const usernameDto = base.fields[0];
        const passwordDto = base.fields[1];
        const missing = Entry.fromKPRPCEntryDTO2(
            { ...base, fields: [{ ...usernameDto, name: undefined }, { ...passwordDto, name: null }] } as unknown as EntryDto2,
            dbSummary
        );
        expect(missing.fields.map(f => f.name)).toEqual(["Username", "Password"]);
        const empty = Entry.fromKPRPCEntryDTO2(
            { ...base, fields: [{ ...usernameDto, name: "" }, { ...passwordDto, name: "" }] } as EntryDto2,
            dbSummary
        );
        expect(empty.fields.map(f => f.name)).toEqual(["Username", "Password"]);
        expect(Field.getDisplayName(empty.fields[0])).toBe("username");
        expect(Field.getDisplayName(empty.fields[1])).toBe("password");
    });

    it("does not throw when the DTO carries expiryTime", () => {
        const entry = readEntry("Bank login with expiry");
        expect(entry.uuid).toBe("ZW50cnktZXhwaXJ5LTAwOQ==");
    });

    describe("T1.13: expiryTime", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("T1.13: copies the DTO's expiryTime as the same ISO string", () => {
            const entry = readEntry("Bank login with expiry");
            expect(entry.expiryTime).toBe("2026-12-31T23:59:59Z");
        });

        it("T1.13: is undefined when the DTO has no expiryTime, without logging a warning", () => {
            const warn = vi.spyOn(KeeLog, "warn");
            const entry = readEntry("Example login");
            expect(entry.expiryTime).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
        });

        it("T1.13: is undefined and logs a warning when the string cannot be parsed", () => {
            const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
            const dto = { ...byTitle("Bank login with expiry"), expiryTime: "not a date" } as unknown as EntryDto2;
            const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
            expect(entry.expiryTime).toBeUndefined();
            expect(warn).toHaveBeenCalledTimes(1);
        });

        it("T1.13: is undefined and logs a warning when the value is not a string", () => {
            const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
            const dto = { ...byTitle("Bank login with expiry"), expiryTime: 1767225599 } as unknown as EntryDto2;
            expect(Entry.fromKPRPCEntryDTO2(dto, dbSummary).expiryTime).toBeUndefined();
            expect(warn).toHaveBeenCalledTimes(1);
        });

        it("T1.13: survives new Entry({ ...e }), EntrySummary.fromEntry and a JSON round trip", () => {
            const entry = readEntry("Bank login with expiry");
            expect(new Entry({ ...entry }).expiryTime).toBe("2026-12-31T23:59:59Z");
            expect(EntrySummary.fromEntry(entry).expiryTime).toBe("2026-12-31T23:59:59Z");
            const roundTripped = JSON.parse(JSON.stringify(entry)) as Entry;
            expect(roundTripped.expiryTime).toBe("2026-12-31T23:59:59Z");
        });

        it("T1.13: is undefined on an Entry built without an expiryTime", () => {
            const entry = new Entry({ title: "No expiry" });
            expect(entry.expiryTime).toBeUndefined();
            expect(EntrySummary.fromEntry(entry).expiryTime).toBeUndefined();
        });
    });

    it("T1.4: an entry with an index icon or no icon member does not throw and has an empty iconImageData", () => {
        const base = byTitle("Example login");
        const indexed = Entry.fromKPRPCEntryDTO2({ ...base, icon: { index: "3" } } as EntryDto2, dbSummary);
        expect(indexed.icon.iconImageData).toBe("");
        const { icon: _icon, ...withoutIcon } = base;
        const missing = Entry.fromKPRPCEntryDTO2(withoutIcon as EntryDto2, dbSummary);
        expect(missing.icon.iconImageData).toBe("");
    });

    it("gives no automation flags for the Default behaviour", () => {
        const entry = readEntry("Example login");
        expect(entry.alwaysAutoFill).toBe(false);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
        expect(entry.neverAutoSubmit).toBe(false);
    });

    it("gives no automation flags when behaviour is missing", () => {
        const dto = { ...byTitle("Example login") };
        delete dto.behaviour;
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        expect(entry.alwaysAutoFill).toBe(false);
        expect(entry.neverAutoSubmit).toBe(false);
    });

    it("T1.2: behaviour 'NeverAutoFillNeverAutoSubmit' sets neverAutoFill and neverAutoSubmit", () => {
        const entry = readEntry("Never auto-fill, never auto-submit");
        expect(entry.neverAutoFill).toBe(true);
        expect(entry.neverAutoSubmit).toBe(true);
        expect(entry.alwaysAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
    });

    it("T1.2: behaviour 'NeverAutoSubmit' sets neverAutoSubmit only", () => {
        const entry = readEntry("Never auto-submit");
        expect(entry.neverAutoSubmit).toBe(true);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.alwaysAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
    });

    it("T1.2: behaviour 'AlwaysAutoFillAlwaysAutoSubmit' sets alwaysAutoFill and alwaysAutoSubmit", () => {
        const entry = readEntry("Always auto-fill and auto-submit");
        expect(entry.alwaysAutoFill).toBe(true);
        expect(entry.alwaysAutoSubmit).toBe(true);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.neverAutoSubmit).toBe(false);
    });

    it("T1.2: behaviour 'AlwaysAutoFill' sets alwaysAutoFill only", () => {
        const entry = readEntry("Always auto-fill");
        expect(entry.alwaysAutoFill).toBe(true);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
        expect(entry.neverAutoSubmit).toBe(false);
    });

    it("T1.2: behaviour 'AlwaysAutoFillNeverAutoSubmit' sets alwaysAutoFill and neverAutoSubmit", () => {
        const entry = readEntry("Always auto-fill, never auto-submit");
        expect(entry.alwaysAutoFill).toBe(true);
        expect(entry.neverAutoSubmit).toBe(true);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
    });

    it("T1.2: unknown behaviour strings are treated as Default", () => {
        const dto = { ...byTitle("Always auto-fill"), behaviour: "SomethingNewer" } as unknown as EntryDto2;
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        expect(entry.alwaysAutoFill).toBe(false);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.alwaysAutoSubmit).toBe(false);
        expect(entry.neverAutoSubmit).toBe(false);
    });
});

describe("Entry.toKPRPCEntryDTO2 (v2 write)", () => {
    it("writes a username, a password and an extra field with valuePaths UserName, Password and '.'", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Placeholder and page 2 field"));
        expect(dto.fields.map(f => f.valuePath)).toEqual(["UserName", "Password", "."]);
    });

    it("writes string values for the username and password fields", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Example login"));
        expect(dto.fields[0].value).toBe("alice");
        expect(dto.fields[1].value).toBe("correct horse");
        expect(typeof dto.fields[0].value).toBe("string");
        expect(typeof dto.fields[1].value).toBe("string");
    });

    it("leaves out an empty username, so a password-only entry sends no UserName field", () => {
        const passwordOnly = new Entry({
            title: "Password only",
            URLs: ["https://login.example.com/"],
            fields: [
                new Field({ name: "Username", type: "text", value: "", locators: [new Locator({ type: "text" })] }),
                new Field({ name: "Password", type: "password", value: "only-pass", locators: [new Locator({ type: "password" })] })
            ]
        });
        const dto = Entry.toKPRPCEntryDTO2(passwordOnly);
        expect(dto.fields.map(f => f.valuePath)).toEqual(["Password"]);
        expect(dto.fields[0].value).toBe("only-pass");
    });

    it("keeps a username that has a value", () => {
        const entry = new Entry({
            title: "Blank password",
            URLs: ["https://login.example.com/"],
            fields: [
                new Field({ name: "Username", type: "text", value: "alice", locators: [new Locator({ type: "text" })] }),
                new Field({ name: "Password", type: "password", value: "", locators: [new Locator({ type: "password" })] })
            ]
        });
        expect(Entry.toKPRPCEntryDTO2(entry).fields.map(f => f.valuePath)).toEqual(["UserName", "Password"]);
    });

    it("writes each field with a matcherConfigs array", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Custom query matcher"));
        for (const f of dto.fields) {
            expect(Array.isArray(f.matcherConfigs)).toBe(true);
            expect(f.matcherConfigs).toHaveLength(1);
        }
    });

    it("copies title, urls and the icon data", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Custom query matcher"));
        expect(dto.title).toBe("Custom query matcher");
        expect(dto.urls).toEqual(["https://shop.example.net/"]);
        expect(dto.icon.base64).toBe("iVBORw0KGgo=");
    });

    it("does not write an expiryTime", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Bank login with expiry"));
        expect((dto as unknown as Record<string, unknown>).expiryTime).toBeUndefined();
    });

    it("T1.2: behaviour is serialised as its string name, e.g. \"behaviour\":\"AlwaysAutoFill\"", () => {
        const json = JSON.stringify(Entry.toKPRPCEntryDTO2(readEntry("Always auto-fill")));
        expect(json).toContain('"behaviour":"AlwaysAutoFill"');
        expect(json).not.toMatch(/"behaviour":\d/);
    });

    describe("T1.2: four flags map to one server behaviour", () => {
        // Starts from a real fixture so the rest of the DTO is valid; only the flags vary.
        const behaviourFor = (flags: Partial<Entry>) =>
            Entry.toKPRPCEntryDTO2(new Entry({ ...readEntry("Example login"), ...flags })).behaviour;

        it("maps no flags to Default", () => {
            expect(behaviourFor({})).toBe("Default");
        });

        it("maps neverAutoFill to NeverAutoFillNeverAutoSubmit", () => {
            expect(behaviourFor({ neverAutoFill: true })).toBe("NeverAutoFillNeverAutoSubmit");
        });

        it("maps neverAutoSubmit alone to NeverAutoSubmit", () => {
            expect(behaviourFor({ neverAutoSubmit: true })).toBe("NeverAutoSubmit");
        });

        it("maps alwaysAutoFill and alwaysAutoSubmit to AlwaysAutoFillAlwaysAutoSubmit", () => {
            expect(behaviourFor({ alwaysAutoFill: true, alwaysAutoSubmit: true })).toBe("AlwaysAutoFillAlwaysAutoSubmit");
        });

        it("maps alwaysAutoFill alone to AlwaysAutoFill", () => {
            expect(behaviourFor({ alwaysAutoFill: true })).toBe("AlwaysAutoFill");
        });

        it("maps alwaysAutoFill and neverAutoSubmit to AlwaysAutoFillNeverAutoSubmit", () => {
            expect(behaviourFor({ alwaysAutoFill: true, neverAutoSubmit: true })).toBe("AlwaysAutoFillNeverAutoSubmit");
        });

        it("D1: alwaysAutoSubmit alone collapses to AlwaysAutoFillAlwaysAutoSubmit", () => {
            expect(behaviourFor({ alwaysAutoSubmit: true })).toBe("AlwaysAutoFillAlwaysAutoSubmit");
        });

        it("D1: neverAutoFill wins over the other flags and collapses to NeverAutoFillNeverAutoSubmit", () => {
            expect(behaviourFor({ neverAutoFill: true, alwaysAutoFill: true, alwaysAutoSubmit: true })).toBe(
                "NeverAutoFillNeverAutoSubmit"
            );
        });
    });

    it("T1.3: a password-only entry has no UserName field and one Password field", () => {
        const login = readEntry("Example login");
        const passwordOnly = new Entry({ ...login, fields: [Entry.getPasswordField(login)] });
        const dto = Entry.toKPRPCEntryDTO2(passwordOnly);
        expect(dto.fields.map(f => f.valuePath)).toEqual(["Password"]);
        expect(dto.fields[0].value).toBe("correct horse");
    });

    it("T1.3: an entry with two text fields and no password sends one UserName and one '.' field", () => {
        const login = readEntry("Example login");
        const username = Entry.getUsernameField(login);
        const twoText = new Entry({
            ...login,
            fields: [username, new Field({ name: "Second", type: "text", value: "second", locators: username.locators })]
        });
        const dto = Entry.toKPRPCEntryDTO2(twoText);
        expect(dto.fields.map(f => f.valuePath)).toEqual(["UserName", "."]);
        expect(dto.fields[0].value).toBe("alice");
        expect(dto.fields[1].value).toBe("second");
    });

    it("T1.3: a username, a password and an extra field get UserName, Password and '.' in that order", () => {
        const login = readEntry("Example login");
        const extra = new Field({ name: "Extra", type: "text", value: "extra", locators: Entry.getUsernameField(login).locators });
        const withExtra = new Entry({ ...login, fields: [...login.fields, extra] });
        const dto = Entry.toKPRPCEntryDTO2(withExtra);
        expect(dto.fields.map(f => f.valuePath)).toEqual(["UserName", "Password", "."]);
    });
    it("T1.5: sends name null for the username and password fields and the normal name for others", () => {
        const login = readEntry("Placeholder and page 2 field");
        const dto = Entry.toKPRPCEntryDTO2(login);
        expect(dto.fields.map(f => f.valuePath)).toEqual(["UserName", "Password", "."]);
        expect(dto.fields[0].name).toBeNull();
        expect(dto.fields[1].name).toBeNull();
        expect(dto.fields[2].name).toBe("Recovery code");
        expect(JSON.parse(JSON.stringify(dto)).fields[0]).toHaveProperty("name", null);
    });
    it("T1.4: the icon member is omitted when iconImageData is empty", () => {
        const login = readEntry("Example login");
        const noIcon = new Entry({ ...login, icon: { version: 1, iconImageData: "" } });
        const dto = Entry.toKPRPCEntryDTO2(noIcon);
        expect(dto.icon).toBeUndefined();
        expect(JSON.parse(JSON.stringify(dto))).not.toHaveProperty("icon");
    });
    it("T1.4: the icon member is sent as { base64 } when iconImageData is present", () => {
        const login = readEntry("Example login");
        const withIcon = new Entry({ ...login, icon: { version: 1, iconImageData: "iVBORw0KGgo=" } });
        const dto = Entry.toKPRPCEntryDTO2(withIcon);
        expect(dto.icon).toEqual({ base64: "iVBORw0KGgo=" });
    });
    it("T1.7: uniqueID is not sent on write", () => {
        const dto = JSON.parse(JSON.stringify(Entry.toKPRPCEntryDTO2(readEntry("Example login"))));
        expect(dto).not.toHaveProperty("uniqueID");
    });
    it("T1.10: a field built from the model has page 1; an unmodified field keeps its stored page (T2.1)", () => {
        for (const titled of entries) {
            const dto = Entry.toKPRPCEntryDTO2(readEntry(titled.title));
            expect(dto.fields.length).toBeGreaterThan(0);
            for (const field of dto.fields) {
                const stored = titled.fields.find(f => f.uuid === field.uuid);
                expect(field.page).toBe(stored?.page ?? 1);
            }
        }
    });
});

describe("T1.7: UUIDs", () => {
    const decodedLength = (uuid: string) => atob(uuid).length;

    it("T1.7: new field UUIDs decode (atob) to 16 bytes, for v1 reads, DTO2 writes and defaults", () => {
        const v1 = Field.fromKPRPCFieldDTO({ name: "x", value: "y", type: "Text" } as unknown as FieldDto);
        const defaulted = new Field({ name: "z", value: "w" });
        const locators = Entry.getUsernameField(readEntry("Example login")).locators;
        const written = Field.toKPRPCFieldDTO2(new Field({ name: "q", value: "r", locators }), "other");
        for (const uuid of [v1.uuid, defaulted.uuid, written.uuid]) {
            expect(decodedLength(uuid)).toBe(16);
        }
        expect(v1.uuid).not.toBe(defaulted.uuid);
    });

    it("T1.7: server-supplied field UUIDs pass through unchanged on read then write", () => {
        const login = readEntry("Example login");
        const dto = Entry.toKPRPCEntryDTO2(login);
        const sourceUuids = byTitle("Example login").fields.map(f => f.uuid);
        expect(sourceUuids.every(u => typeof u === "string" && u.length > 0)).toBe(true);
        expect(login.fields.map(f => f.uuid)).toEqual(sourceUuids);
        expect(dto.fields.map(f => f.uuid)).toEqual(sourceUuids);
    });
});

describe("Field.toKPRPCFieldDTO2 and Field.fromKPRPCFieldDTO2", () => {
    it("builds a Field from a custom-matcher FieldDto2 and back again with the same matcher id", () => {
        const field = Field.fromKPRPCFieldDTO2(
            byTitle("Custom query matcher").fields[1]
        );
        const dto = Field.toKPRPCFieldDTO2(field, "other");
        expect(dto.valuePath).toBe(".");
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["acct-no"]);
    });
});

describe("T1.6: Field DTO robustness", () => {
    const baseDto = (overrides: Record<string, unknown>) =>
        ({
            uuid: "ZmllbGQtMDAx",
            name: "Field",
            valuePath: ".",
            value: "",
            resolvedValue: "x",
            page: 1,
            type: "Text",
            ...overrides
        }) as unknown as FieldDto2;

    it("reads a field with no matcherConfigs using the default for its type", () => {
        const text = Field.fromKPRPCFieldDTO2(baseDto({ type: "Text", matcherConfigs: undefined }));
        expect(text.locators[0].type).toBe("text");
        expect(text.locators[0].id).toBe("");
        expect(text.locators[0].name).toBe("");

        const password = Field.fromKPRPCFieldDTO2(baseDto({ type: "Password", matcherConfigs: null }));
        expect(password.locators[0].type).toBe("password");
    });

    it("gives an empty locator for a Custom matcher without a customMatcher", () => {
        const field = Field.fromKPRPCFieldDTO2(
            baseDto({
                type: "Otp",
                matcherConfigs: [{ matcherType: "Custom" }]
            })
        );
        expect(field.locators).toHaveLength(1);
        expect(field.locators[0].id).toBe("");
        expect(field.locators[0].name).toBe("");
        expect(field.locators[0].type).toBe("");
    });

    it("always serialises UserName and Password values as strings", () => {
        const username = Field.fromKPRPCFieldDTO2(baseDto({ type: "Text", valuePath: "UserName" }));
        const password = Field.fromKPRPCFieldDTO2(baseDto({ type: "Password", valuePath: "Password" }));
        for (const [field, role] of [
            [username, "username"],
            [password, "password"]
        ] as const) {
            for (const value of [undefined, null]) {
                const broken = { ...field, value } as unknown as Field;
                const dto = Field.toKPRPCFieldDTO2(broken, role);
                expect(dto.value).toBe("");
            }
            const normal = Field.toKPRPCFieldDTO2(field, role);
            expect(typeof normal.value).toBe("string");
        }
    });

    it("sends a matcherConfigs array and a uuid for every written field", () => {
        const field = Field.fromKPRPCFieldDTO2(baseDto({ type: "Text", valuePath: "." }));
        const dto = Field.toKPRPCFieldDTO2(field, "other");
        expect(Array.isArray(dto.matcherConfigs)).toBe(true);
        expect(dto.matcherConfigs).toHaveLength(1);
        expect(dto.uuid).toBe("ZmllbGQtMDAx");

        const noUuid = Field.toKPRPCFieldDTO2({ ...field, uuid: undefined } as unknown as Field, "other");
        expect(typeof noUuid.uuid).toBe("string");
        expect(noUuid.uuid.length).toBeGreaterThan(0);
    });
});
