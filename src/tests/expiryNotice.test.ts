import { describe, expect, it } from "vitest";
import { EXPIRY_NOTICE_MAX_LISTED, expiryNoticeItems, type NoticeCandidate } from "../popup/expiryNotice";
import { expiryKey } from "../common/expiry";

const NOW = Date.parse("2026-11-07T10:00:00Z");
const EXPIRED = "2026-11-01T12:00:00Z";
const SOON = "2026-11-09T12:00:00Z";
const FAR = "2027-06-01T12:00:00Z";

function candidate(uuid: string, extra: Partial<NoticeCandidate> = {}): NoticeCandidate {
    return { dbFileName: "personal.kdbx", uuid, title: "Login " + uuid, urls: ["https://login.example.com/"], ...extra };
}

const base = { mode: "remind" as const, reminderDays: 7, snoozes: {}, now: NOW };

describe("expiryNoticeItems", () => {
    it("reports nothing when no entry is expired or expiring soon", () => {
        expect(expiryNoticeItems([candidate("a", { expiryTime: FAR }), candidate("b")], base)).toEqual([]);
    });

    it("reports an expired entry and an entry expiring soon, with their status text", () => {
        const items = expiryNoticeItems(
            [candidate("a", { expiryTime: EXPIRED }), candidate("b", { expiryTime: SOON })],
            base
        );
        expect(items.map(i => i.title)).toEqual(["Login a", "Login b"]);
        expect(items[0].statusText).toBe("expiry_chip_expired");
        expect(items[1].statusText).toContain("expiry_chip_days");
        expect(items[0].key).toBe(expiryKey("personal.kdbx", "a"));
    });

    it("lists the most urgent first", () => {
        const items = expiryNoticeItems(
            [
                candidate("soon", { expiryTime: SOON }),
                candidate("older", { expiryTime: "2026-10-01T12:00:00Z" }),
                candidate("newer", { expiryTime: "2026-11-05T12:00:00Z" })
            ],
            base
        );
        expect(items.map(i => i.title)).toEqual(["Login older", "Login newer", "Login soon"]);
    });

    it("leaves out a snoozed entry until its snooze ends", () => {
        const key = expiryKey("personal.kdbx", "a");
        const candidates = [candidate("a", { expiryTime: EXPIRED }), candidate("b", { expiryTime: EXPIRED })];
        const snoozed = expiryNoticeItems(candidates, { ...base, snoozes: { [key]: NOW + 1000 } });
        expect(snoozed.map(i => i.title)).toEqual(["Login b"]);
        const ended = expiryNoticeItems(candidates, { ...base, snoozes: { [key]: NOW - 1 } });
        expect(ended.map(i => i.title)).toEqual(["Login a", "Login b"]);
    });

    it("shows an entry once when it is both a matched login and a saved login for the site", () => {
        const items = expiryNoticeItems(
            [candidate("a", { expiryTime: EXPIRED, title: "From matches" }), candidate("a", { expiryTime: EXPIRED, title: "From site" })],
            base
        );
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe("From matches");
    });

    it("keys an entry by its database as well as its uuid", () => {
        const items = expiryNoticeItems(
            [
                candidate("a", { expiryTime: EXPIRED, dbFileName: "one.kdbx" }),
                candidate("a", { expiryTime: EXPIRED, dbFileName: "two.kdbx" })
            ],
            base
        );
        expect(items).toHaveLength(2);
    });

    it("reports nothing in hide mode, where expired entries are not shown", () => {
        expect(expiryNoticeItems([candidate("a", { expiryTime: EXPIRED })], { ...base, mode: "hide" })).toEqual([]);
    });

    it("uses the configured reminder window", () => {
        const c = [candidate("a", { expiryTime: SOON })];
        expect(expiryNoticeItems(c, { ...base, reminderDays: 0 })).toEqual([]);
        expect(expiryNoticeItems(c, { ...base, reminderDays: 7 })).toHaveLength(1);
    });

    it("gives the change-password URL of the first http(s) URL, or null", () => {
        const items = expiryNoticeItems(
            [
                candidate("a", { expiryTime: EXPIRED, urls: ["androidapp://com.example", "https://login.example.com/x"] }),
                candidate("b", { expiryTime: EXPIRED, urls: ["cmd://something"] })
            ],
            base
        );
        expect(items[0].changeUrl).toBe("https://login.example.com/x");
        expect(items[1].changeUrl).toBeNull();
    });

    it("leaves out an entry whose expiry is missing or unreadable", () => {
        expect(expiryNoticeItems([candidate("a"), candidate("b", { expiryTime: "soon" })], base)).toEqual([]);
    });

    it("has room for three listed entries before the 'and N more' line", () => {
        expect(EXPIRY_NOTICE_MAX_LISTED).toBe(3);
        const many = ["a", "b", "c", "d", "e"].map(u => candidate(u, { expiryTime: EXPIRED }));
        expect(expiryNoticeItems(many, base)).toHaveLength(5);
    });
});
