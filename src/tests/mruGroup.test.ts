import { describe, expect, it } from "vitest";
import { PRIMARY_MRU_GROUP_KEY, rememberMruGroup } from "../background/mruGroup";

describe("rememberMruGroup", () => {
    it("sets both the per-database key and the primary key", () => {
        const config: { mruGroup?: { [key: string]: string } } = {};
        rememberMruGroup(config, "work.kdbx", "group-1");
        expect(config.mruGroup).toEqual({
            "work.kdbx": "group-1",
            [PRIMARY_MRU_GROUP_KEY]: "group-1"
        });
    });

    it("keeps other databases' entries and overwrites the previous choice", () => {
        const config = { mruGroup: { "home.kdbx": "old", "work.kdbx": "old-work" } };
        rememberMruGroup(config, "work.kdbx", "group-2");
        expect(config.mruGroup).toEqual({
            "home.kdbx": "old",
            "work.kdbx": "group-2",
            [PRIMARY_MRU_GROUP_KEY]: "group-2"
        });
    });

    it("creates the mruGroup map when it is missing", () => {
        const config: { mruGroup?: { [key: string]: string } } = {};
        rememberMruGroup(config, "db.kdbx", "g");
        expect(config.mruGroup?.["db.kdbx"]).toBe("g");
    });
});
