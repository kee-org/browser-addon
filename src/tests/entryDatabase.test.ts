import { describe, it, expect } from "vitest";
import { entryDatabaseLabel } from "../popup/entryDatabase";
import { Entry } from "../common/model/Entry";
import { Database } from "../common/model/Database";

const personal = new Database({ name: "Personal", fileName: "C:\\kp\\personal.kdbx" });
const work = new Database({ name: "Work", fileName: "C:\\kp\\work.kdbx" });

function entryIn(db: Partial<Database>) {
    return new Entry({ title: "Example", database: new Database(db) });
}

describe("entryDatabaseLabel", () => {
    it("is empty when only one database is open", () => {
        expect(entryDatabaseLabel(entryIn(personal), [personal])).toBe("");
    });

    it("is empty when no databases are known", () => {
        expect(entryDatabaseLabel(entryIn(personal), [])).toBe("");
        expect(entryDatabaseLabel(entryIn(personal), undefined)).toBe("");
    });

    it("is empty without an entry", () => {
        expect(entryDatabaseLabel(undefined, [personal, work])).toBe("");
    });

    it("names the entry's database when several are open", () => {
        expect(entryDatabaseLabel(entryIn(work), [personal, work])).toBe("Work");
    });

    it("falls back to the open database with the same file name", () => {
        expect(entryDatabaseLabel(entryIn({ fileName: work.fileName }), [personal, work])).toBe("Work");
    });

    it("falls back to the file name when no open database matches", () => {
        expect(entryDatabaseLabel(entryIn({ fileName: "other.kdbx" }), [personal, work])).toBe("other.kdbx");
    });

    it("is empty when the entry's database is unknown", () => {
        expect(entryDatabaseLabel(entryIn({}), [personal, work])).toBe("");
    });
});
