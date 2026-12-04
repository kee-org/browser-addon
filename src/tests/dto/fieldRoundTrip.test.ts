import { describe, expect, it } from "vitest";
import { Entry } from "../../common/model/Entry";
import { Field } from "../../common/model/Field";
import { Locator } from "../../common/model/Locator";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { FieldMatcher } from "../../common/model/KPRPCDTOs";
import {
    DatabaseSummaryDto2,
    EntryDto2,
    FieldDto,
    FieldDto2,
    FieldMatcherConfig,
    FieldMatcherType,
    FieldTypeEnum,
    PlaceholderHandling
} from "../../common/model/KPRPCDTOs";
import { SaveState } from "../../common/SaveState";
import { reconcileFieldLists } from "../../popup/reconcileFieldLists";
import { supplementEntryState } from "../../popup/supplementEntryState";
import findEntriesJson from "./fixtures/findEntries-v2.json";

// T2.1: server field data that Kee does not model survives a save from Kee.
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
const fieldDtoByName = (title: string, name: string) => {
    const dto = byTitle(title).fields.find(f => f.name === name);
    if (!dto) throw new Error(`No field "${name}" in "${title}"`);
    return dto;
};

describe("T2.1: unmodified fields keep the server data Kee does not model", () => {
    it("keeps the raw placeholder, page 2, placeholderHandling and matchers through a password save", () => {
        const stored = readEntry("Placeholder and page 2 field");
        const saveState = {
            submittedData: {
                url: "https://login.example.com/",
                title: "Placeholder and page 2 field",
                fields: [
                    new Field({
                        name: "Password",
                        type: "password",
                        value: "new secret",
                        locators: [new Locator({ id: "pw", name: "password", type: "password" })]
                    })
                ]
            }
        } as unknown as SaveState;

        const updated = supplementEntryState(stored, saveState) as unknown as Entry;
        const dto = Entry.toKPRPCEntryDTO2(updated);

        const recovery = dto.fields.find(f => f.name === "Recovery code");
        expect(recovery.valuePath).toBe(".");
        expect(recovery.value).toBe("{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}");
        expect(recovery.page).toBe(2);
        expect(recovery.placeholderHandling).toBe("Enabled");
        expect(recovery.matcherConfigs).toEqual(
            fieldDtoByName("Placeholder and page 2 field", "Recovery code").matcherConfigs
        );

        const password = dto.fields.find(f => f.valuePath === "Password");
        expect(password.value).toBe("new secret");
        expect(password.name).toBeNull();
        expect(password.page).toBe(1);

        const username = dto.fields.find(f => f.valuePath === "UserName");
        expect(username.value).toBe("gina");
        expect(username.name).toBeNull();
    });

    it("keeps the full multi-value matcher config of an unmodified '.' field", () => {
        const dto = Entry.toKPRPCEntryDTO2(readEntry("Custom query matcher"));
        const account = dto.fields.find(f => f.name === "Account number");
        expect(account.valuePath).toBe(".");
        expect(account.matcherConfigs).toEqual(
            fieldDtoByName("Custom query matcher", "Account number").matcherConfigs
        );
    });

    it("keeps page, placeholderHandling and matchers of an edited '.' field, and sends the typed value", () => {
        const recovery = readEntry("Placeholder and page 2 field").fields.find(f => f.name === "Recovery code");
        const changed = new Field({ ...recovery, value: "new code" });
        const dto = Field.toKPRPCFieldDTO2(changed, "other");
        expect(dto.value).toBe("new code");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.valuePath).toBe(".");
        expect(dto.matcherConfigs).toEqual(
            fieldDtoByName("Placeholder and page 2 field", "Recovery code").matcherConfigs
        );
    });

    it("keeps page and placeholderHandling when the locator changes, and sends the raw value while it is unmodified", () => {
        const recovery = readEntry("Placeholder and page 2 field").fields.find(f => f.name === "Recovery code");
        const relocated = new Field({ ...recovery, locators: [new Locator({ id: "other", type: "password" })] });
        const dto = Field.toKPRPCFieldDTO2(relocated, "other");
        expect(dto.value).toBe("{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.matcherConfigs).toHaveLength(1);
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["other"]);
        expect(dto.matcherConfigs[0].customMatcher.names).toEqual([]);
        expect(dto.matcherConfigs[0].customMatcher.types).toEqual(["password"]);
    });

    it("uses the role-derived valuePath when a '.' field has become the username", () => {
        // The username was removed in the popup, so the first text field is now this "." field.
        const login = readEntry("Custom query matcher");
        const account = login.fields.find(f => f.name === "Account number");
        const becameUsername = new Entry({ ...login, fields: [account] });
        const dto = Entry.toKPRPCEntryDTO2(becameUsername);
        expect(dto.fields[0].valuePath).toBe("UserName");
        expect(dto.fields[0].value).toBe("ACC-0042");
        expect(dto.fields[0].page).toBe(1);
    });

    it("uses the role-derived valuePath when a UserName field has become an ordinary field", () => {
        const login = readEntry("Example login");
        const username = Entry.getUsernameField(login);
        const other = new Field({ name: "Second", type: "text", value: "second", locators: username.locators });
        const demoted = new Entry({ ...login, fields: [other, username] });
        const dto = Entry.toKPRPCEntryDTO2(demoted);
        expect(dto.fields[1].valuePath).toBe(".");
        expect(dto.fields[1].value).toBe("alice");
    });
});

describe("T2.1: kprpcV2 is plain data and does not leak into v1 writes", () => {
    it("is set on fields read from v2 and not on fields read from v1", () => {
        const v2 = readEntry("Placeholder and page 2 field");
        expect(v2.fields.every(f => f.kprpcV2 !== undefined)).toBe(true);
        const v1 = Field.fromKPRPCFieldDTO({ name: "x", value: "y", type: "Text" } as unknown as FieldDto);
        expect(v1.kprpcV2).toBeUndefined();
    });

    it("survives a JSON round trip and a spread, and gives the same v2 write", () => {
        const field = readEntry("Placeholder and page 2 field").fields.find(f => f.name === "Recovery code");
        const copy = new Field(JSON.parse(JSON.stringify(field)));
        const spread = new Field({ ...field });
        expect(copy.kprpcV2).toEqual(field.kprpcV2);
        expect(spread.kprpcV2).toEqual(field.kprpcV2);
        expect(Field.toKPRPCFieldDTO2(copy, "other")).toEqual(Field.toKPRPCFieldDTO2(field, "other"));
    });

    it("is absent from the v1 write of a v2-read entry", () => {
        const entry = readEntry("Placeholder and page 2 field");
        const dto = Entry.toKPRPCEntryDTO(entry);
        expect(JSON.stringify(dto)).not.toContain("kprpcV2");
        expect(JSON.stringify(dto)).not.toContain("valuePath");
        for (const f of dto.formFieldList) {
            expect(Object.keys(f)).not.toContain("kprpcV2");
        }
    });
});

describe("Locator.equals", () => {
    it("compares every locator member and treats a missing list as an empty one", () => {
        const base = new Locator({ id: "a", name: "b", type: "text" });
        expect(Locator.equals(base, new Locator({ id: "a", name: "b", type: "text", labels: [] }))).toBe(true);
        expect(Locator.equals(base, new Locator({ id: "a", name: "b", type: "text", labels: ["L"] }))).toBe(false);
        expect(Locator.equals(base, new Locator({ id: "a", name: "b", type: "text", query: "input" }))).toBe(false);
        expect(Locator.equals(base, new Locator({ id: "x", name: "b", type: "text" }))).toBe(false);
    });

    it("works on JSON copies of a locator", () => {
        const locator = new Locator({ id: "a", labels: ["L"], autocompleteValues: ["username"] });
        expect(Locator.equals(locator, JSON.parse(JSON.stringify(locator)) as Locator)).toBe(true);
    });
});

const PLACEHOLDER = "{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}";

// A "." field whose stored matcher carries data Kee does not model: matchLogic, weight, actionOnMatch,
// min/maxLength, a second id, a second query and a second matcher.
const extrasRecoveryDto = () =>
    ({
        uuid: "cmVjb3ZlcnktZmllbGQtMDA3",
        name: "Recovery code",
        valuePath: ".",
        value: PLACEHOLDER,
        resolvedValue: "hunter2",
        page: 2,
        type: FieldTypeEnum.Password,
        placeholderHandling: PlaceholderHandling.Enabled,
        matcherConfigs: [
            {
                customMatcher: {
                    matchLogic: "All",
                    ids: ["rec-id", "rec-id-2"],
                    names: ["recovery"],
                    types: ["password"],
                    queries: ["input.rec", "input.rec2"],
                    labels: ["Recovery"],
                    autocompleteValues: [],
                    minLength: 8,
                    maxLength: 64
                },
                weight: 3,
                actionOnMatch: "WeightedMatch"
            },
            {
                customMatcher: { ids: ["second"], names: [], types: ["password"], queries: [], labels: [], autocompleteValues: [] }
            }
        ]
    }) as unknown as FieldDto2;

// A password field on page 2 with a stored custom matcher that has a weight and a different id.
const passwordDto = () =>
    ({
        uuid: "cGFzcy1maWVsZC0wMDk=",
        valuePath: "Password",
        resolvedValue: "g1n4",
        page: 2,
        type: FieldTypeEnum.Password,
        placeholderHandling: PlaceholderHandling.Enabled,
        matcherConfigs: [
            {
                customMatcher: { ids: ["pw-old"], names: [], types: ["password"], queries: [], labels: [], autocompleteValues: [] },
                weight: 5
            }
        ]
    }) as unknown as FieldDto2;

describe("T2.1: an edited field keeps the server data Kee does not model", () => {
    it("(a) an edited '.' field sends the typed value, not the placeholder, and keeps page, placeholderHandling and extra matchers", () => {
        const field = Field.fromKPRPCFieldDTO2(extrasRecoveryDto());
        const edited = new Field({ ...field, value: "typed by user" });
        const dto = Field.toKPRPCFieldDTO2(edited, "other");
        expect(dto.value).toBe("typed by user");
        expect(dto.value).not.toBe(PLACEHOLDER);
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.matcherConfigs).toEqual(extrasRecoveryDto().matcherConfigs);
    });

    it("(b) a changed locator updates the modelled members and keeps the un-modelled ones and matcherConfigs[1..]", () => {
        const field = Field.fromKPRPCFieldDTO2(extrasRecoveryDto());
        const relocated = new Field({
            ...field,
            locators: [new Locator({ id: "new-id", name: "recovery", type: "password", query: "input.new", labels: ["Recovery"] })]
        });
        const dto = Field.toKPRPCFieldDTO2(relocated, "other");
        const [first, second] = dto.matcherConfigs;
        expect(first.customMatcher.ids).toEqual(["new-id", "rec-id-2"]);
        expect(first.customMatcher.names).toEqual(["recovery"]);
        expect(first.customMatcher.types).toEqual(["password"]);
        expect(first.customMatcher.queries).toEqual(["input.new", "input.rec2"]);
        expect(first.customMatcher.labels).toEqual(["Recovery"]);
        expect(first.customMatcher.autocompleteValues).toBeUndefined();
        expect(first.customMatcher.matchLogic).toBe("All");
        expect(first.customMatcher.minLength).toBe(8);
        expect(first.customMatcher.maxLength).toBe(64);
        expect(first.weight).toBe(3);
        expect(first.actionOnMatch).toBe("WeightedMatch");
        expect(second).toEqual(extrasRecoveryDto().matcherConfigs[1]);
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
    });

    it("(b) a cleared locator removes the modelled first value and keeps the rest", () => {
        const field = Field.fromKPRPCFieldDTO2(extrasRecoveryDto());
        const cleared = new Field({ ...field, locators: [new Locator({ type: "password" })] });
        const [first] = Field.toKPRPCFieldDTO2(cleared, "other").matcherConfigs;
        expect(first.customMatcher.ids).toEqual(["rec-id-2"]);
        expect(first.customMatcher.names).toEqual([]);
        expect(first.customMatcher.queries).toEqual(["input.rec2"]);
        expect(first.customMatcher.labels).toBeUndefined();
        expect(first.customMatcher.minLength).toBe(8);
    });
});

describe("T2.1: matched DOM fields in reconcileFieldLists keep the server data of the old field", () => {
    const domPassword = (overrides: Partial<Field>) =>
        new Field({
            name: "Password",
            type: "password",
            value: "g1n4",
            locators: [new Locator({ id: "pw", name: "password", type: "password" })],
            ...overrides
        });

    it("(c) matched by value (password site): kprpcV2 is carried and the write keeps page 2, placeholder and matchers", () => {
        const old = Field.fromKPRPCFieldDTO2(passwordDto());
        const [result] = reconcileFieldLists([old], [domPassword({})]);
        expect(result.kprpcV2).toEqual(old.kprpcV2);
        const dto = Field.toKPRPCFieldDTO2(result, "password");
        expect(dto.valuePath).toBe("Password");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.name).toBeNull();
        // The locator changed (the DOM field has an id and name), so the stored weight survives.
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["pw"]);
        expect(dto.matcherConfigs[0].customMatcher.names).toEqual(["password"]);
        expect(dto.matcherConfigs[0].weight).toBe(5);
    });

    it("(c) matched by locator with a changed value (password site): the new value is sent and the stored matcher is kept verbatim", () => {
        const old = Field.fromKPRPCFieldDTO2(passwordDto());
        const [result] = reconcileFieldLists(
            [old],
            [domPassword({ value: "typed", locators: [new Locator({ id: "pw-old", type: "password" })] })]
        );
        expect(result.kprpcV2).toEqual(old.kprpcV2);
        const dto = Field.toKPRPCFieldDTO2(result, "password");
        expect(dto.value).toBe("typed");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.matcherConfigs).toEqual(passwordDto().matcherConfigs);
    });

    it("(c) matched by type fallback (password site): page, placeholder and the weight survive the new locator", () => {
        const old = Field.fromKPRPCFieldDTO2(passwordDto());
        const [result] = reconcileFieldLists(
            [old],
            [domPassword({ value: "zzz", locators: [new Locator({ id: "other", name: "x", type: "password" })] })]
        );
        const dto = Field.toKPRPCFieldDTO2(result, "password");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["other"]);
        expect(dto.matcherConfigs[0].customMatcher.names).toEqual(["x"]);
        expect(dto.matcherConfigs[0].weight).toBe(5);
    });

    it("(c) matched by type fallback to a text field of a different role: the write is built from the model", () => {
        const accountDto = {
            uuid: "YWNjdC1maWVsZC0wMDg=",
            name: "Account number",
            valuePath: ".",
            value: PLACEHOLDER,
            resolvedValue: "ACC-0042",
            page: 2,
            type: FieldTypeEnum.Text,
            placeholderHandling: PlaceholderHandling.Enabled,
            matcherConfigs: [{ customMatcher: { ids: ["acct-no"], names: [], types: ["text"], queries: [], labels: [], autocompleteValues: [] } }]
        } as unknown as FieldDto2;
        const old = Field.fromKPRPCFieldDTO2(accountDto);
        const dom = new Field({
            name: "Email",
            type: "text",
            value: "someone@example.com",
            locators: [new Locator({ id: "email", name: "email", type: "text" })]
        });
        const [result] = reconcileFieldLists([old], [dom]);
        expect(result.kprpcV2).toEqual(old.kprpcV2);
        const dto = Field.toKPRPCFieldDTO2(result, "username");
        expect(dto.valuePath).toBe("UserName");
        expect(dto.page).toBe(1);
        expect(dto.placeholderHandling).toBeUndefined();
        expect(dto.matcherConfigs).toHaveLength(1);
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["email"]);
        expect(JSON.stringify(dto)).not.toContain("acct-no");
    });

    it("(c) matched by type fallback to a text field of the same role ('other'): page and placeholder survive", () => {
        const accountDto = {
            uuid: "YWNjdC1maWVsZC0wMDg=",
            name: "Account number",
            valuePath: ".",
            value: PLACEHOLDER,
            resolvedValue: "ACC-0042",
            page: 2,
            type: FieldTypeEnum.Text,
            placeholderHandling: PlaceholderHandling.Enabled,
            matcherConfigs: [{ customMatcher: { ids: ["acct-no"], names: [], types: ["text"], queries: [], labels: [], autocompleteValues: [] } }]
        } as unknown as FieldDto2;
        const old = Field.fromKPRPCFieldDTO2(accountDto);
        const dom = new Field({
            name: "Account number",
            type: "text",
            value: "ACC-0099",
            locators: [new Locator({ id: "acct", name: "acct", type: "text" })]
        });
        const [result] = reconcileFieldLists([old], [dom]);
        const dto = Field.toKPRPCFieldDTO2(result, "other");
        expect(dto.valuePath).toBe(".");
        expect(dto.value).toBe("ACC-0099");
        expect(dto.page).toBe(2);
        expect(dto.placeholderHandling).toBe("Enabled");
        expect(dto.matcherConfigs[0].customMatcher.ids).toEqual(["acct"]);
    });

    it("(d) the third match site (other field types) carries kprpcV2 too", () => {
        const toggleDto = {
            uuid: "dG9nZ2xlLWZpZWxk",
            name: "Remember me",
            valuePath: ".",
            value: "true",
            resolvedValue: "true",
            page: 2,
            type: FieldTypeEnum.Toggle,
            matcherConfigs: [{ customMatcher: { ids: ["remember"], names: [], types: ["checkbox"], queries: [], labels: [], autocompleteValues: [] } }]
        } as unknown as FieldDto2;
        const old = Field.fromKPRPCFieldDTO2(toggleDto);
        const dom = new Field({
            name: "Remember me",
            type: "boolean",
            value: "true",
            locators: [new Locator({ id: "remember", type: "checkbox" })]
        });
        const [result] = reconcileFieldLists([old], [dom]);
        expect(result.kprpcV2).toEqual(old.kprpcV2);
        const dto = Field.toKPRPCFieldDTO2(result, "other");
        expect(dto.page).toBe(2);
        expect(dto.matcherConfigs).toEqual(toggleDto.matcherConfigs);
    });

    it("(e) a reconciled field survives a JSON round trip with the same write", () => {
        const old = Field.fromKPRPCFieldDTO2(passwordDto());
        const [result] = reconcileFieldLists([old], [domPassword({ value: "typed", locators: [new Locator({ id: "pw-old", type: "password" })] })]);
        const copy = new Field(JSON.parse(JSON.stringify(result)));
        expect(Field.toKPRPCFieldDTO2(copy, "password")).toEqual(Field.toKPRPCFieldDTO2(result, "password"));
    });
});

describe("T2.1: v1 writes and helper behaviour", () => {
    it("(f) a v1 write of a field with kprpcV2 is the same as one without it", () => {
        const field = Field.fromKPRPCFieldDTO2(extrasRecoveryDto());
        const without = new Field({ ...field, kprpcV2: undefined });
        expect(Field.toKPRPCFieldDTO(field, false)).toEqual(Field.toKPRPCFieldDTO(without, false));
        expect(Field.toKPRPCFieldDTO(field, false).page).toBe(-1);
    });

    it("(g) mergeModelled: a missing stored config gives the built one", () => {
        const built = FieldMatcherConfig.fromLocator(new Locator({ id: "a", type: "text" }));
        expect(FieldMatcherConfig.mergeModelled(undefined, built)).toEqual(built);
    });

    it("(g) mergeModelled: a stored default heuristic gives the built custom matcher, keeping weight and actionOnMatch", () => {
        const stored = new FieldMatcherConfig({ matcherType: FieldMatcherType.PasswordDefaultHeuristic, weight: 2, actionOnMatch: "TotalMatch" as never });
        const built = FieldMatcherConfig.fromLocator(new Locator({ id: "a", type: "password" }), FieldMatcherType.PasswordDefaultHeuristic);
        const merged = FieldMatcherConfig.mergeModelled(stored, built);
        expect(merged.matcherType).toBeUndefined();
        expect(merged.customMatcher.ids).toEqual(["a"]);
        expect(merged.weight).toBe(2);
        expect(merged.actionOnMatch).toBe("TotalMatch");
    });

    it("(g) mergeModelled: a collapse to a default heuristic drops the stored customMatcher and keeps weight and actionOnMatch", () => {
        const stored = {
            customMatcher: { matchLogic: "All", ids: ["x"], names: ["y"], types: ["password"], queries: [], minLength: 4 },
            weight: 7,
            actionOnMatch: "WeightedBlock"
        } as unknown as FieldMatcherConfig;
        const built = FieldMatcherConfig.fromLocator(new Locator({ type: "password" }), FieldMatcherType.PasswordDefaultHeuristic);
        const merged = FieldMatcherConfig.mergeModelled(stored, built);
        expect(merged.matcherType).toBe(FieldMatcherType.PasswordDefaultHeuristic);
        expect(merged.customMatcher).toBeUndefined();
        expect(merged.weight).toBe(7);
        expect(merged.actionOnMatch).toBe("WeightedBlock");
    });

    it("(g) mergeModelled: missing and empty arrays are treated as empty and nothing stale is left in the first slot", () => {
        const stored = { customMatcher: { ids: undefined, names: [] } } as unknown as FieldMatcherConfig;
        const built = FieldMatcherConfig.fromLocator(new Locator({ id: "n", name: "m", type: "text" }));
        const merged = FieldMatcherConfig.mergeModelled(stored, built);
        expect(merged.customMatcher.ids).toEqual(["n"]);
        expect(merged.customMatcher.names).toEqual(["m"]);
        expect(merged.customMatcher.queries).toEqual([]);
        expect(merged.customMatcher.labels).toBeUndefined();
    });

    it("(g) mergeModelled: a cleared locator leaves no stale first value, and labels from the stored config are not kept", () => {
        const stored = new FieldMatcherConfig({
            customMatcher: new FieldMatcher({ ids: ["old"], names: ["old"], labels: ["Old label"], autocompleteValues: ["username"] })
        });
        const built = FieldMatcherConfig.fromLocator(new Locator({ type: "text" }));
        const merged = FieldMatcherConfig.mergeModelled(stored, built);
        expect(merged.customMatcher.ids).toEqual([]);
        expect(merged.customMatcher.names).toEqual([]);
        expect(merged.customMatcher.labels).toBeUndefined();
        expect(merged.customMatcher.autocompleteValues).toBeUndefined();
    });

    it("(g) mergeModelled does not change its inputs", () => {
        const stored = extrasRecoveryDto().matcherConfigs[0];
        const before = JSON.stringify(stored);
        const built = FieldMatcherConfig.fromLocator(new Locator({ id: "z", type: "password" }));
        FieldMatcherConfig.mergeModelled(stored, built);
        expect(JSON.stringify(stored)).toBe(before);
    });
});

describe("sign-in steps on fields", () => {
    const stepDto = (page: number | undefined) =>
        ({
            uuid: "c3RlcC1maWVsZC0wMDE=",
            name: "Code",
            valuePath: ".",
            value: "123",
            resolvedValue: "123",
            page,
            type: FieldTypeEnum.Text,
            matcherConfigs: [
                {
                    customMatcher: {
                        ids: ["code"],
                        names: [],
                        types: ["text"],
                        queries: [],
                        labels: [],
                        autocompleteValues: []
                    }
                }
            ]
        }) as unknown as FieldDto2;

    it("a v2 read takes the step from the server's page", () => {
        expect(Field.fromKPRPCFieldDTO2(stepDto(3)).step).toBe(3);
        expect(Field.fromKPRPCFieldDTO2(stepDto(undefined)).step).toBeUndefined();
    });

    it("an unmodified stored field with page 3 is written back as page 3", () => {
        const field = Field.fromKPRPCFieldDTO2(stepDto(3));
        expect(Field.toKPRPCFieldDTO2(field, "other").page).toBe(3);
    });

    it("a step set by Kee is written as the page", () => {
        const field = Field.fromKPRPCFieldDTO2(stepDto(3));
        const moved = new Field({ ...field, step: 2 });
        expect(Field.toKPRPCFieldDTO2(moved, "other").page).toBe(2);
    });

    it("a new field without a step is written as page 1", () => {
        const field = new Field({
            name: "Code",
            type: "text",
            value: "123",
            locators: [new Locator({ id: "code", type: "text" })]
        });
        expect(Field.toKPRPCFieldDTO2(field, "other").page).toBe(1);
    });

    it("a step that is not a positive whole number falls back to the stored page", () => {
        const field = Field.fromKPRPCFieldDTO2(stepDto(3));
        for (const step of [0, -1, 1.5, NaN]) {
            const odd = new Field({ ...field, step });
            expect(Field.toKPRPCFieldDTO2(odd, "other").page).toBe(3);
        }
    });

    it("the v1 write still sends page -1, even for a field with a step", () => {
        const field = new Field({
            name: "Code",
            type: "text",
            value: "123",
            step: 2,
            locators: [new Locator({ id: "code", type: "text" })]
        });
        expect(Field.toKPRPCFieldDTO(field, false).page).toBe(-1);
    });

    it("a v1 read leaves the step undefined", () => {
        const field = Field.fromKPRPCFieldDTO({
            name: "x",
            value: "y",
            type: "Text",
            page: 3
        } as unknown as FieldDto);
        expect(field.step).toBeUndefined();
    });
});
