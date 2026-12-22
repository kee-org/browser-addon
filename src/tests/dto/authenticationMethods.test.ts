import { describe, expect, it } from "vitest";
import { Entry } from "../../common/model/Entry";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { DatabaseSummaryDto2, EntryDto, EntryDto2 } from "../../common/model/KPRPCDTOs";
import findEntriesJson from "./fixtures/findEntries-v2.json";

// C4: a v2 entry keeps the server's authenticationMethods, and UpdateEntry sends them back unchanged.
const entries = findEntriesJson as unknown as EntryDto2[];
const exampleDto = (): EntryDto2 => {
    const dto = entries.find(e => e.title === "Example login");
    if (!dto) throw new Error('No fixture entry titled "Example login"');
    return JSON.parse(JSON.stringify(dto)) as EntryDto2;
};
const dbSummary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
    entries[0].db as unknown as DatabaseSummaryDto2
);

// Mirrors the popup: the entry crosses postMessage and comes back as plain JSON.
const throughPort = (entry: Entry): Entry => JSON.parse(JSON.stringify(entry)) as Entry;

describe("C4: v2 authenticationMethods passthrough", () => {
    it("C4: a passkey entry round-trips through postMessage and UpdateEntry unchanged", () => {
        const dto = { ...exampleDto(), authenticationMethods: ["passkey"] };
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        const out = Entry.toKPRPCEntryDTO2(throughPort(entry));
        expect(out.authenticationMethods).toEqual(["passkey"]);
    });

    it("C4: a password and passkey entry round-trips through postMessage and UpdateEntry unchanged", () => {
        const dto = { ...exampleDto(), authenticationMethods: ["password", "passkey"] };
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        const out = Entry.toKPRPCEntryDTO2(throughPort(entry));
        expect(out.authenticationMethods).toEqual(["password", "passkey"]);
    });

    it("C4: the stored methods survive being copied into a new Entry, as the save views do", () => {
        const dto = { ...exampleDto(), authenticationMethods: ["password", "passkey"] };
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        const edited = new Entry({ ...throughPort(entry), title: "Edited" });
        expect(Entry.toKPRPCEntryDTO2(edited).authenticationMethods).toEqual(["password", "passkey"]);
    });

    it("C4: AddEntry always sends password, even for a copy of a passkey entry", () => {
        const dto = { ...exampleDto(), authenticationMethods: ["passkey"] };
        const copy = new Entry({ ...throughPort(Entry.fromKPRPCEntryDTO2(dto, dbSummary)), title: "Copy" });
        expect(Entry.toKPRPCEntryDTO2(copy, false, true).authenticationMethods).toEqual(["password"]);
        expect(Entry.toKPRPCEntryDTO2(copy, false, false).authenticationMethods).toEqual(["passkey"]);
    });

    it("C4: a new entry with no stored value sends password", () => {
        const entry = new Entry({
            URLs: ["https://login.example.com/"],
            title: "New",
            fields: []
        });
        expect(entry.authenticationMethods).toBeUndefined();
        expect(Entry.toKPRPCEntryDTO2(entry).authenticationMethods).toEqual(["password"]);
    });

    it("C4: an entry from a v1 session converted for v2 sends password", () => {
        const v1 = {
            uRLs: ["https://login.example.com/"],
            title: "From v1",
            uniqueID: "djE=",
            formFieldList: [],
            iconImageData: "",
            parent: { title: "Personal", uniqueID: "cm9vdA==", path: "Personal" }
        } as unknown as EntryDto;
        const entry = new Entry({ ...throughPort(Entry.fromKPRPCEntryDTO(v1, dbSummary)) });
        expect(Entry.toKPRPCEntryDTO2(entry).authenticationMethods).toEqual(["password"]);
    });

    it("C4: a non-array authenticationMethods from the server is dropped, so the save sends password", () => {
        const dto = { ...exampleDto(), authenticationMethods: "passkey" } as unknown as EntryDto2;
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        expect(entry.authenticationMethods).toBeUndefined();
        expect(Entry.toKPRPCEntryDTO2(entry).authenticationMethods).toEqual(["password"]);
    });

    it("C4: the DTO and the entry do not share the authenticationMethods array", () => {
        const dto = { ...exampleDto(), authenticationMethods: ["password", "passkey"] };
        const entry = Entry.fromKPRPCEntryDTO2(dto, dbSummary);
        // The server's DTO is not aliased by the model.
        dto.authenticationMethods.push("mutated-after-read");
        expect(entry.authenticationMethods).toEqual(["password", "passkey"]);

        const out = Entry.toKPRPCEntryDTO2(entry);
        expect(out.authenticationMethods).not.toBe(entry.authenticationMethods);
        out.authenticationMethods.push("mutated-in-dto");
        expect(entry.authenticationMethods).toEqual(["password", "passkey"]);
    });
});
