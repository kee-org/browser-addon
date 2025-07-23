import { describe, expect, it } from "vitest";
import { Entry } from "../../common/model/Entry";
import { DatabaseDto, EntryDto, EntryDto2 } from "../../common/model/KPRPCDTOs";
import findEntriesJson from "./fixtures/findEntries-v2-two-databases.json";
import findLoginsJson from "./fixtures/findLogins-v1-two-databases.json";

// A single FindEntries/FindLogins session response can span several open databases.
// Each entry carries its own db, so entries must keep their own database identity.
const v2Entries = findEntriesJson as unknown as EntryDto2[];
const v1Entries = findLoginsJson as unknown as EntryDto[];

describe("Entry.fromKPRPCFindResultDTO2 (v2 FindEntries, two databases)", () => {
    it("gives each entry its own database, not the first result's", () => {
        const personal = Entry.fromKPRPCFindResultDTO2(v2Entries[0], v2Entries[0].db);
        const work = Entry.fromKPRPCFindResultDTO2(v2Entries[1], v2Entries[0].db);
        expect(personal.database.name).toBe("Personal");
        expect(personal.database.fileName).toBe("personal.kdbx");
        expect(work.database.name).toBe("Work");
        expect(work.database.fileName).toBe("work.kdbx");
    });

    it("falls back to the supplied db when an entry has none", () => {
        const { db: _omitted, ...withoutDb } = v2Entries[1];
        const entry = Entry.fromKPRPCFindResultDTO2(
            withoutDb as unknown as EntryDto2,
            v2Entries[0].db
        );
        expect(entry.database.fileName).toBe("personal.kdbx");
    });

    it("keeps the entry's own db identity even when the fallback differs", () => {
        const entry = Entry.fromKPRPCFindResultDTO2(v2Entries[1], v2Entries[0].db);
        expect(entry.database.fileName).toBe("work.kdbx");
        expect(entry.parentGroup.title).toBe("Work");
    });
});

describe("Entry.fromKPRPCFindResultDTO (v1 FindLogins, two databases)", () => {
    it("gives each entry its own database, not the first result's", () => {
        const personal = Entry.fromKPRPCFindResultDTO(v1Entries[0], v1Entries[0].db);
        const work = Entry.fromKPRPCFindResultDTO(v1Entries[1], v1Entries[0].db);
        expect(personal.database.name).toBe("Personal");
        expect(personal.database.fileName).toBe("personal.kdbx");
        expect(work.database.name).toBe("Work");
        expect(work.database.fileName).toBe("work.kdbx");
    });

    it("falls back to the supplied db when an entry has none", () => {
        const { db: _omitted, ...withoutDb } = v1Entries[1];
        const entry = Entry.fromKPRPCFindResultDTO(
            withoutDb as unknown as EntryDto,
            v1Entries[0].db as DatabaseDto
        );
        expect(entry.database.fileName).toBe("personal.kdbx");
    });
});
