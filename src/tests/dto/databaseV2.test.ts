import { describe, expect, it, vi } from "vitest";
import { Database } from "../../common/model/Database";
import { Entry } from "../../common/model/Entry";
import { EntrySummary } from "../../common/model/EntrySummary";
import { Group } from "../../common/model/Group";
import { DatabaseDto2, GroupDto2, LightEntryDto2 } from "../../common/model/KPRPCDTOs";
import { SessionType } from "../../common/model/SessionType";
import { KeeLog } from "../../common/Logger";
import allDatabasesJson from "./fixtures/allDatabases-v2.json";

// AllDatabases(false) returns an array of DatabaseDto2, one per open database.
const dbDtos = allDatabasesJson as unknown as DatabaseDto2[];
const SESSION_FEATURES = ["KPRPC_FEATURE_DTO_V2"];
const personal = () =>
    Database.fromKPRPCDatabaseDTO2(dbDtos[0], SessionType.Websocket, SESSION_FEATURES);

const SAVINGS_UUID = "c2F2aW5ncy1ncm91cC0wMDE=";

describe("Database.fromKPRPCDatabaseDTO2 (AllDatabases v2)", () => {
    it("maps name, fileName, active and session details", () => {
        const db = personal();
        expect(db.name).toBe("Personal");
        expect(db.fileName).toBe("personal.kdbx");
        expect(db.active).toBe(true);
        expect(db.sessionType).toBe(SessionType.Websocket);
        expect(db.sessionFeatures).toEqual(SESSION_FEATURES);
    });

    it("maps the nested group tree and its paths", () => {
        const root = personal().root;
        expect(root.title).toBe("Personal");
        expect(root.groups.map(g => g.title)).toEqual(["Banking", "Empty"]);
        const banking = root.groups[0];
        expect(banking.path).toBe("Personal/Banking");
        expect(banking.groups[0].title).toBe("Savings");
        expect(banking.groups[0].path).toBe("Personal/Banking/Savings");
    });

    it("maps child light entries to entry summaries", () => {
        const root = personal().root;
        expect(root.entrySummaries).toHaveLength(1);
        const summary = root.entrySummaries[0];
        expect(summary.title).toBe("News site");
        expect(summary.usernameName).toBe("Username");
        expect(summary.usernameValue).toBe("alice");
        expect(summary.url).toBe("https://news.example.org/");
        expect(summary.dbFileName).toBe("personal.kdbx");
        expect(summary.path).toBe("Personal");
    });

    it("finds a nested group by uuid", () => {
        const root = personal().root;
        const savings = Group.matchingId(root, SAVINGS_UUID);
        expect(savings).not.toBeNull();
        expect(savings.title).toBe("Savings");
        expect(Group.containsId(root, SAVINGS_UUID)).toBe(true);
    });

    it("maps a second database in the same response", () => {
        const work = Database.fromKPRPCDatabaseDTO2(dbDtos[1], SessionType.Websocket, SESSION_FEATURES);
        expect(work.name).toBe("Work");
        expect(work.fileName).toBe("work.kdbx");
        expect(work.active).toBe(false);
        expect(work.root.groups).toHaveLength(0);
    });

    it("maps a group icon given as base64", () => {
        const banking = personal().root.groups[0];
        expect(banking.icon.iconImageData).toBe(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
        );
    });

    it("T1.4: the database icon is read from the 'icon' member", () => {
        const icon = personal().icon;
        expect(icon.iconImageData).not.toBe("");
        expect(icon.iconImageData).toBe(dbDtos[0].icon.base64);
    });

    it("T1.4: a database with no icon member gives an empty iconImageData", () => {
        const db = Database.fromKPRPCDatabaseDTO2(
            { ...dbDtos[0], icon: undefined },
            SessionType.Websocket,
            SESSION_FEATURES
        );
        expect(db.icon.iconImageData).toBe("");
    });

    it("T1.4: a database with an index icon gives an empty iconImageData", () => {
        const db = Database.fromKPRPCDatabaseDTO2(
            { ...dbDtos[1], icon: { index: "3" } },
            SessionType.Websocket,
            SESSION_FEATURES
        );
        expect(db.icon.iconImageData).toBe("");
    });

    it("T1.4: a group with an index icon gives an empty iconImageData instead of undefined", () => {
        const group = dbDtos[0].root.childGroups[0] as GroupDto2;
        const indexed = Group.fromKPRPCGroupDTO2({ ...group, icon: { index: "3" } }, "personal.kdbx");
        expect(indexed.icon.iconImageData).toBe("");
    });

    it("T1.4: a group with no icon member gives an empty iconImageData", () => {
        const group = dbDtos[0].root.childGroups[0] as GroupDto2;
        const missing = Group.fromKPRPCGroupDTO2({ ...group, icon: undefined }, "personal.kdbx");
        expect(missing.icon.iconImageData).toBe("");
    });
});

describe("EntrySummary.fromKPRPCLightEntryDto2", () => {
    it("maps a light entry with a username, urls and path", () => {
        const dto = dbDtos[0].root.childGroups[0].childLightEntries[0] as LightEntryDto2;
        const summary = EntrySummary.fromKPRPCLightEntryDto2(dto, "Personal/Banking", "personal.kdbx");
        expect(summary.uuid).toBe("YmFuay1lbnRyeS0wMDAx");
        expect(summary.title).toBe("Bank login");
        expect(summary.usernameName).toBe("Customer number");
        expect(summary.usernameValue).toBe("100200300");
        expect(summary.uRLs).toEqual(["https://bank.example.com/login"]);
        expect(summary.path).toBe("Personal/Banking");
        expect(summary.dbFileName).toBe("personal.kdbx");
    });

    describe("T1.13: expiryTime", () => {
        const lightBank = () => dbDtos[0].root.childGroups[0].childLightEntries[0] as LightEntryDto2;
        const readSummary = (dto: LightEntryDto2) =>
            EntrySummary.fromKPRPCLightEntryDto2(dto, "Personal/Banking", "personal.kdbx");

        it("T1.13: copies the light entry's expiryTime as the same ISO string", () => {
            expect(readSummary(lightBank()).expiryTime).toBe("2026-12-31T23:59:59Z");
        });

        it("T1.13: is undefined when the light entry has no expiryTime, without logging a warning", () => {
            const warn = vi.spyOn(KeeLog, "warn");
            const { expiryTime: _expiry, ...withoutExpiry } = lightBank();
            expect(readSummary(withoutExpiry as LightEntryDto2).expiryTime).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
            warn.mockRestore();
        });

        it("T1.13: is undefined and logs a warning when the string cannot be parsed", () => {
            const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => {});
            expect(readSummary({ ...lightBank(), expiryTime: "soon" }).expiryTime).toBeUndefined();
            expect(warn).toHaveBeenCalledTimes(1);
            warn.mockRestore();
        });

        it("T1.13: survives EntrySummary.fromEntry and a JSON round trip", () => {
            const summary = readSummary(lightBank());
            const roundTripped = JSON.parse(JSON.stringify(summary)) as EntrySummary;
            expect(roundTripped.expiryTime).toBe("2026-12-31T23:59:59Z");

            const entry = new Entry({ title: "Bank login", expiryTime: summary.expiryTime });
            expect(EntrySummary.fromEntry(entry).expiryTime).toBe("2026-12-31T23:59:59Z");
        });
    });
    it("T1.4: a light entry with an index icon gives an empty iconImageData instead of undefined", () => {
        const dto = dbDtos[0].root.childGroups[0].childLightEntries[0] as LightEntryDto2;
        const summary = EntrySummary.fromKPRPCLightEntryDto2(
            { ...dto, icon: { index: "3" } },
            "Personal/Banking",
            "personal.kdbx"
        );
        expect(summary.icon.iconImageData).toBe("");
    });
});
