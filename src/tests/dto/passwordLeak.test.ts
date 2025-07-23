import { afterEach, describe, expect, it, vi } from "vitest";
import { Entry } from "../../common/model/Entry";
import { EntrySummary } from "../../common/model/EntrySummary";
import { Group } from "../../common/model/Group";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { DatabaseSummaryDto2, EntryDto, EntryDto2, GroupDto2, LightEntryDto2 } from "../../common/model/KPRPCDTOs";
import { KeeLog } from "../../common/Logger";
import { passwordLeakDetail, passwordLeakWarning } from "../../common/passwordLeak";
import findEntriesJson from "./fixtures/findEntries-v2.json";
import findLoginsJson from "./fixtures/findLogins-v1-keepassrpc.json";

// Breach status (passwordLeaked, passwordLeakCount) is output only, from the v2 read DTOs.
const entries = findEntriesJson as unknown as EntryDto2[];
const baseDto = entries.find(e => e.title === "Example login");
const dbSummary = DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(
    entries[0].db as unknown as DatabaseSummaryDto2
);
const withLeak = (extra: Record<string, unknown>) => ({ ...baseDto, ...extra }) as unknown as EntryDto2;
const lightWithLeak = (extra: Record<string, unknown>) =>
    ({ urls: ["https://login.example.com/"], title: "Light", uniqueID: "bGlnaHQ=", usernameName: "Username", usernameValue: "alice", icon: { index: "0" }, authenticationMethods: ["password"], ...extra }) as unknown as LightEntryDto2;

describe("breach status on v2 entry reads (Entry.fromKPRPCEntryDTO2)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("copies passwordLeaked true and a count", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 1234 }), dbSummary);
        expect(entry.passwordLeaked).toBe(true);
        expect(entry.passwordLeakCount).toBe(1234);
    });

    it("copies passwordLeaked false as false (recorded as secure)", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: false }), dbSummary);
        expect(entry.passwordLeaked).toBe(false);
        expect(entry.passwordLeakCount).toBeUndefined();
    });

    it("leaves both undefined when the DTO has no breach members, without a warning", () => {
        const warn = vi.spyOn(KeeLog, "warn");
        const entry = Entry.fromKPRPCEntryDTO2(baseDto as EntryDto2, dbSummary);
        expect(entry.passwordLeaked).toBeUndefined();
        expect(entry.passwordLeakCount).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it("treats null as absent, without a warning", () => {
        const warn = vi.spyOn(KeeLog, "warn");
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: null, passwordLeakCount: null }), dbSummary);
        expect(entry.passwordLeaked).toBeUndefined();
        expect(entry.passwordLeakCount).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["a string", "yes"],
        ["a number", 1],
        ["an object", {}]
    ])("drops a passwordLeaked that is %s, with a warning", (_label, value) => {
        const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: value }), dbSummary);
        expect(entry.passwordLeaked).toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["a negative number", -1],
        ["a fraction", 1.5],
        ["a string", "12"],
        ["NaN", Number.NaN],
        ["beyond the safe integer range", Number.MAX_SAFE_INTEGER + 2]
    ])("drops a passwordLeakCount that is %s, with a warning", (_label, value) => {
        const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: value }), dbSummary);
        expect(entry.passwordLeakCount).toBeUndefined();
        expect(entry.passwordLeaked).toBe(true);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("keeps a count of zero", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 0 }), dbSummary);
        expect(entry.passwordLeakCount).toBe(0);
    });
});

describe("breach status on v2 search results (EntrySummary.fromKPRPCLightEntryDto2)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("copies both members", () => {
        const summary = EntrySummary.fromKPRPCLightEntryDto2(lightWithLeak({ passwordLeaked: true, passwordLeakCount: 7 }), "Personal", "personal.kdbx");
        expect(summary.passwordLeaked).toBe(true);
        expect(summary.passwordLeakCount).toBe(7);
    });

    it("keeps absent members absent", () => {
        const summary = EntrySummary.fromKPRPCLightEntryDto2(lightWithLeak({}), "Personal", "personal.kdbx");
        expect(summary.passwordLeaked).toBeUndefined();
        expect(summary.passwordLeakCount).toBeUndefined();
        expect(JSON.parse(JSON.stringify(summary))).not.toHaveProperty("passwordLeaked");
    });

    it("drops wrong types, with a warning", () => {
        const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
        const summary = EntrySummary.fromKPRPCLightEntryDto2(lightWithLeak({ passwordLeaked: "true", passwordLeakCount: "3" }), "Personal", "personal.kdbx");
        expect(summary.passwordLeaked).toBeUndefined();
        expect(summary.passwordLeakCount).toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it("is populated through a group conversion (Group.fromKPRPCGroupDTO2)", () => {
        const group = {
            title: "Personal",
            uniqueID: "cm9vdA==",
            icon: { index: "0" },
            path: "Personal",
            childLightEntries: [lightWithLeak({ passwordLeaked: true, passwordLeakCount: 2 })],
            childGroups: []
        } as unknown as GroupDto2;
        const summary = Group.fromKPRPCGroupDTO2(group, "personal.kdbx").entrySummaries[0];
        expect(summary.passwordLeaked).toBe(true);
        expect(summary.passwordLeakCount).toBe(2);
    });
});

describe("breach status survives copies and JSON round trips", () => {
    it("is kept by EntrySummary.fromEntry and by new Entry({ ...e })", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 5 }), dbSummary);
        expect(new Entry({ ...entry }).passwordLeaked).toBe(true);
        expect(new Entry({ ...entry }).passwordLeakCount).toBe(5);
        const summary = EntrySummary.fromEntry(entry);
        expect(summary.passwordLeaked).toBe(true);
        expect(summary.passwordLeakCount).toBe(5);
    });

    it("survives JSON.stringify and JSON.parse for an entry and a summary", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 5 }), dbSummary);
        const entryCopy = JSON.parse(JSON.stringify(entry)) as Entry;
        expect(entryCopy.passwordLeaked).toBe(true);
        expect(entryCopy.passwordLeakCount).toBe(5);
        const summaryCopy = JSON.parse(JSON.stringify(EntrySummary.fromEntry(entry))) as EntrySummary;
        expect(summaryCopy.passwordLeaked).toBe(true);
        expect(summaryCopy.passwordLeakCount).toBe(5);
    });

    it("is undefined on an entry built without the members", () => {
        const entry = new Entry({ title: "Plain" });
        expect(entry.passwordLeaked).toBeUndefined();
        expect(EntrySummary.fromEntry(entry).passwordLeakCount).toBeUndefined();
    });
});

describe("breach status is never sent to the server", () => {
    it("is absent from the v2 outgoing payload, even for a leaked entry", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 9 }), dbSummary);
        const dto = Entry.toKPRPCEntryDTO2(entry);
        expect(dto).not.toHaveProperty("passwordLeaked");
        expect(dto).not.toHaveProperty("passwordLeakCount");
        expect(JSON.stringify(dto)).not.toContain("passwordLeak");
    });

    it("is absent from the v1 outgoing payload, even for a leaked entry", () => {
        const entry = Entry.fromKPRPCEntryDTO2(withLeak({ passwordLeaked: true, passwordLeakCount: 9 }), dbSummary);
        const dto = Entry.toKPRPCEntryDTO(entry);
        expect(JSON.stringify(dto)).not.toContain("passwordLeak");
    });

    it("v1 reads ignore the members even when a v1 response carries them", () => {
        const v1 = (findLoginsJson as unknown as EntryDto[])[0];
        const dbDto = v1.db as unknown as DatabaseSummaryDto2;
        const entry = Entry.fromKPRPCEntryDTO(
            { ...v1, passwordLeaked: true, passwordLeakCount: 3 } as unknown as EntryDto,
            DatabaseSummary.fromKPRPCDatabaseSummaryDTO(dbDto as any)
        );
        expect(entry.passwordLeaked).toBeUndefined();
        expect(entry.passwordLeakCount).toBeUndefined();
    });
});

describe("passwordLeakWarning and passwordLeakDetail (src/common/passwordLeak.ts)", () => {
    // The unit test chrome stub returns the key, so the message key and substitutions are checked.
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("shows nothing for undefined or false", () => {
        const spy = vi.spyOn(chrome.i18n, "getMessage");
        expect(passwordLeakWarning(undefined, 4)).toBe("");
        expect(passwordLeakWarning(false, 4)).toBe("");
        expect(passwordLeakDetail(undefined)).toBe("");
        expect(passwordLeakDetail(false, 4)).toBe("");
        expect(spy).not.toHaveBeenCalled();
    });

    it("uses the base message when the count is unknown", () => {
        const spy = vi.spyOn(chrome.i18n, "getMessage");
        expect(passwordLeakWarning(true)).toBe("password_leaked_warning");
        expect(spy).toHaveBeenCalledWith("password_leaked_warning");
    });

    it("uses the base message for a count of zero", () => {
        expect(passwordLeakWarning(true, 0)).toBe("password_leaked_warning");
    });

    it("uses the 'seen once' message for a count of one", () => {
        const spy = vi.spyOn(chrome.i18n, "getMessage");
        expect(passwordLeakWarning(true, 1)).toBe("password_leaked_warning_count_once");
        expect(spy).toHaveBeenCalledWith("password_leaked_warning_count_once");
    });

    it("formats the count with toLocaleString for more than one", () => {
        const spy = vi.spyOn(chrome.i18n, "getMessage");
        passwordLeakWarning(true, 1234);
        expect(spy).toHaveBeenCalledWith("password_leaked_warning_count", [(1234).toLocaleString()]);
    });

    it("puts the warning into the detail sentence", () => {
        const spy = vi.spyOn(chrome.i18n, "getMessage");
        passwordLeakDetail(true, 2);
        // The stub returns keys, so the warning inside the detail is the warning key.
        expect(spy).toHaveBeenCalledWith("password_leaked_detail", ["password_leaked_warning_count"]);
    });
});
