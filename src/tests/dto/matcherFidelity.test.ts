import { describe, expect, it } from "vitest";
import { Entry } from "../../common/model/Entry";
import { Field } from "../../common/model/Field";
import { Locator } from "../../common/model/Locator";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import {
    DatabaseSummaryDto2,
    EntryDto2,
    FieldMatcherConfig,
    FieldMatcherType,
    cleanAutocompleteValues,
    cleanMatcherLabels
} from "../../common/model/KPRPCDTOs";
import findEntriesJson from "./fixtures/findEntries-v2.json";

// T2.2: matcher fidelity when reading and writing labels, autocomplete values and queries.
const entries = findEntriesJson as unknown as EntryDto2[];
const dbSummary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
    entries[0].db as unknown as DatabaseSummaryDto2
);
const readEntry = (title: string) => {
    const dto = entries.find(e => e.title === title);
    if (!dto) throw new Error(`No fixture entry titled "${title}"`);
    return Entry.fromKPRPCEntryDTO2(dto, dbSummary);
};

describe("T2.2: cleanMatcherLabels", () => {
    it("trims, collapses whitespace and drops empty entries", () => {
        expect(cleanMatcherLabels(["  Email\n\taddress ", "", "   ", "Password"])).toEqual([
            "Email address",
            "Password"
        ]);
    });

    it("drops case-insensitive duplicates and keeps the first spelling", () => {
        expect(cleanMatcherLabels(["Member ID", "member id", "MEMBER   ID", "Other"])).toEqual([
            "Member ID",
            "Other"
        ]);
    });

    it("keeps at most 5 labels", () => {
        const labels = ["a", "b", "c", "d", "e", "f", "g"];
        expect(cleanMatcherLabels(labels)).toEqual(["a", "b", "c", "d", "e"]);
    });

    it("caps each label at 100 characters, counting code points", () => {
        const long = cleanMatcherLabels(["x".repeat(150)]);
        expect(long[0].length).toBe(100);
        const emoji = cleanMatcherLabels(["😀".repeat(101)]);
        expect(Array.from(emoji[0]).length).toBe(100);
    });

    it("returns an empty list for missing or empty input", () => {
        expect(cleanMatcherLabels(undefined)).toEqual([]);
        expect(cleanMatcherLabels([])).toEqual([]);
    });
});

describe("T2.2: cleanAutocompleteValues", () => {
    it("drops new-password, on and off case-insensitively", () => {
        expect(cleanAutocompleteValues(["NEW-PASSWORD", "on", " Off ", "username"])).toEqual(["username"]);
    });

    it("trims, drops empty values and case-insensitive duplicates", () => {
        expect(cleanAutocompleteValues([" username ", "", "USERNAME", "current-password"])).toEqual([
            "username",
            "current-password"
        ]);
    });

    it("returns an empty list for missing input", () => {
        expect(cleanAutocompleteValues(undefined)).toEqual([]);
    });
});

describe("T2.2: FieldMatcherConfig.fromLocator", () => {
    it("collapses a field whose only autocomplete value is new-password to the default matcher", () => {
        const locator = new Locator({
            id: "",
            name: "",
            type: "password",
            autocompleteValues: ["new-password"]
        });
        const mc = FieldMatcherConfig.fromLocator(locator, FieldMatcherType.PasswordDefaultHeuristic);
        expect(mc.matcherType).toBe(FieldMatcherType.PasswordDefaultHeuristic);
        expect(mc.customMatcher).toBeUndefined();
    });

    it("keeps a Custom matcher when a non-ignored autocomplete value remains", () => {
        const locator = new Locator({
            id: "",
            name: "",
            type: "password",
            autocompleteValues: ["new-password", "current-password"]
        });
        const mc = FieldMatcherConfig.fromLocator(locator, FieldMatcherType.PasswordDefaultHeuristic);
        expect(mc.matcherType).toBeUndefined();
        expect(mc.customMatcher.autocompleteValues).toEqual(["current-password"]);
    });

    it("sends cleaned labels and leaves the lists out when they are empty", () => {
        const withLabels = FieldMatcherConfig.fromLocator(
            new Locator({ id: "", name: "", type: "text", labels: [" Member  ID ", "member id"] })
        );
        expect(withLabels.customMatcher.labels).toEqual(["Member ID"]);
        expect(withLabels.customMatcher.autocompleteValues).toBeUndefined();

        const bare = FieldMatcherConfig.fromLocator(new Locator({ id: "x", name: "", type: "text" }));
        expect("labels" in bare.customMatcher).toBe(false);
        expect("autocompleteValues" in bare.customMatcher).toBe(false);
    });

    it("sends the query as queries[0]", () => {
        const mc = FieldMatcherConfig.fromLocator(new Locator({ id: "a", query: "input.acct", type: "text" }));
        expect(mc.customMatcher.queries).toEqual(["input.acct"]);
    });
});

describe("T2.2: reading and writing matcher data", () => {
    it("a field with no id or name but with a label is stored as a Custom matcher with cleaned labels", () => {
        const field = new Field({
            name: "Member ID",
            uuid: "u1",
            type: "text",
            value: "",
            locators: [new Locator({ id: "", name: "", type: "text", labels: ["  Member   ID ", "member id", "Please enter your member ID. Must be 8 digits."] })]
        });
        const dto = Field.toKPRPCFieldDTO2(field, "username");
        expect(dto.matcherConfigs).toHaveLength(1);
        expect(dto.matcherConfigs[0].matcherType).toBeUndefined();
        expect(dto.matcherConfigs[0].customMatcher.labels).toEqual([
            "Member ID",
            "Please enter your member ID. Must be 8 digits."
        ]);
    });

    it("a field with a label only is still collapsed to the default when no label survives cleaning", () => {
        const field = new Field({
            name: "Username",
            uuid: "u2",
            type: "text",
            value: "",
            locators: [new Locator({ id: "", name: "", type: "text", labels: ["   ", ""] })]
        });
        const dto = Field.toKPRPCFieldDTO2(field, "username");
        expect(dto.matcherConfigs[0].matcherType).toBe(FieldMatcherType.UsernameDefaultHeuristic);
        expect(dto.matcherConfigs[0].customMatcher).toBeUndefined();
    });

    it("keeps labels through a read, then write, then read again", () => {
        const stored = readEntry("Custom query matcher");
        const dto = Entry.toKPRPCEntryDTO2(stored);
        const account = dto.fields.find(f => f.name === "Account number");
        expect(account.matcherConfigs[0].customMatcher.labels).toEqual(["Account number"]);
        expect(account.matcherConfigs[0].customMatcher.queries).toEqual(["input[data-testid='acct']"]);

        const again = Entry.fromKPRPCEntryDTO2(
            { ...entries.find(e => e.title === "Custom query matcher"), fields: [account] } as unknown as EntryDto2,
            dbSummary
        );
        expect(again.fields[0].locators[0].labels).toEqual(["Account number"]);
        expect(again.fields[0].locators[0].query).toBe("input[data-testid='acct']");
    });

    it("a field edited in Kee sends its own cleaned labels rather than the stored ones", () => {
        const stored = readEntry("Custom query matcher").fields.find(f => f.name === "Account number");
        const edited = new Field({
            ...stored,
            value: "ACC-9999",
            locators: [new Locator({ ...stored.locators[0], labels: ["Account  number", "Account number", "Must be 8 digits"] })]
        } as unknown as Field);
        const dto = Field.toKPRPCFieldDTO2(edited, "other");
        expect(dto.matcherConfigs[0].customMatcher.labels).toEqual(["Account number", "Must be 8 digits"]);
    });

    it("the v1 write does not send labels or autocomplete values", () => {
        const field = new Field({
            name: "Username",
            uuid: "u3",
            type: "text",
            value: "gina",
            locators: [new Locator({ id: "u", name: "user", type: "text", labels: ["Username"], autocompleteValues: ["username"] })]
        });
        const dto = Field.toKPRPCFieldDTO(field, true);
        expect(Object.keys(dto).sort()).toEqual(["displayName", "id", "name", "page", "type", "value"]);
    });
});
