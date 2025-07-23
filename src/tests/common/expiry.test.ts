import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    DAY_MS,
    EXPIRY_PRESETS,
    MAX_SNOOZES,
    choiceForExpiryChange,
    expiryChangeForChoice,
    expiryDtoValue,
    expiryKey,
    expiryStatus,
    formatExpiryTime,
    isExpiryTime,
    isHiddenByExpiry,
    isSnoozed,
    nextLocalMidnight,
    presetExpiryTime,
    pruneSnoozes,
    readExpiredEntriesMode,
    readReminderDays
} from "../../common/expiry";

const iso = (s: string) => Date.parse(s);
const NOW = iso("2026-11-07T10:00:00Z");

describe("expiryStatus", () => {
    it.each([
        ["undefined", undefined, "none", 0],
        ["null", null, "none", 0],
        ["a number", 1767225599, "none", 0],
        ["an unparseable string", "soon", "none", 0],
        ["an empty string", "", "none", 0],
        ["well in the past", "2020-01-01T00:00:00Z", "expired", -2502],
        ["exactly now (expired)", "2026-11-07T10:00:00Z", "expired", 0],
        ["a second ago (expired)", "2026-11-07T09:59:59Z", "expired", 0],
        ["later today UTC (soon, not ok)", "2026-11-07T20:00:00Z", "soon", 0],
        ["tomorrow morning UTC", "2026-11-08T08:00:00Z", "soon", 1],
        ["two days ahead, inside 7 days", "2026-11-09T12:00:00Z", "soon", 2],
        ["exactly 7 days ahead (inside the window)", "2026-11-14T10:00:00Z", "soon", 7],
        ["one second beyond 7 days", "2026-11-14T10:00:01Z", "ok", 7],
        ["far in the future", "2026-12-31T23:59:59Z", "ok", 54]
    ])("classifies %s", (_label, value, state, days) => {
        expect(expiryStatus(value as string, NOW, 7)).toEqual({ state, daysFromNow: days });
    });

    it("uses UTC calendar days for daysFromNow even when the time is only a few hours away", () => {
        // 23:30 UTC is "today" at 10:00 UTC, although it is 13.5 hours later
        expect(expiryStatus("2026-11-07T23:30:00Z", NOW, 0).daysFromNow).toBe(0);
        // 00:30 UTC the next day is "tomorrow" although it is only 14.5 hours later
        expect(expiryStatus("2026-11-08T00:30:00Z", NOW, 0).daysFromNow).toBe(1);
    });

    it("never reports soon when the reminder window is 0 days", () => {
        expect(expiryStatus("2026-11-07T10:00:01Z", NOW, 0).state).toBe("ok");
        expect(expiryStatus("2026-11-07T10:00:00Z", NOW, 0).state).toBe("expired");
    });

    it("treats a reminder window as exact time, so a 1 day window ends 24 hours after now", () => {
        expect(expiryStatus("2026-11-08T10:00:00Z", NOW, 1).state).toBe("soon");
        expect(expiryStatus("2026-11-08T10:00:01Z", NOW, 1).state).toBe("ok");
    });

    it("gives the month-end and leap-year days correctly", () => {
        const feb28 = iso("2028-02-28T12:00:00Z");
        expect(expiryStatus("2028-02-29T12:00:00Z", feb28, 7).daysFromNow).toBe(1);
        expect(expiryStatus("2028-03-01T12:00:00Z", feb28, 7).daysFromNow).toBe(2);
        expect(expiryStatus("2027-03-01T00:00:00Z", iso("2027-02-28T12:00:00Z"), 7).daysFromNow).toBe(1);
    });

    it("is unaffected by the local time zone (UTC arithmetic)", () => {
        const tzBefore = process.env.TZ;
        try {
            process.env.TZ = "Pacific/Auckland";
            expect(expiryStatus("2026-11-08T08:00:00Z", NOW, 7).daysFromNow).toBe(1);
        } finally {
            process.env.TZ = tzBefore;
        }
    });

    it("returns none for a non-finite now", () => {
        expect(expiryStatus("2026-11-08T08:00:00Z", Number.NaN, 7).state).toBe("none");
    });
});

describe("formatExpiryTime", () => {
    it("writes the server's exact form, dropping milliseconds", () => {
        expect(formatExpiryTime(iso("2026-12-31T23:59:59.999Z"))).toBe("2026-12-31T23:59:59Z");
        expect(formatExpiryTime(iso("2026-01-02T03:04:05Z"))).toBe("2026-01-02T03:04:05Z");
    });

    it("throws for an invalid time", () => {
        expect(() => formatExpiryTime(Number.NaN)).toThrow(RangeError);
    });
});

describe("isExpiryTime", () => {
    it.each([
        ["2026-12-31T23:59:59Z", true],
        ["2026-12-31T23:59:59.000Z", false],
        ["2026-12-31T23:59:59+00:00", false],
        ["2026-12-31", false],
        ["2026-02-30T00:00:00Z", false],
        ["", false],
        [1767225599, false],
        [undefined, false]
    ])("%j is %s", (value, ok) => {
        expect(isExpiryTime(value)).toBe(ok);
    });
});

describe("presetExpiryTime", () => {
    const at = (s: string) => iso(s);

    it.each([
        ["1w", "2026-11-07T10:00:00Z", "2026-11-14T10:00:00Z"],
        ["2w", "2026-11-07T10:00:00Z", "2026-11-21T10:00:00Z"],
        ["1m", "2026-11-07T10:00:00Z", "2026-12-07T10:00:00Z"],
        ["3m", "2026-11-07T10:00:00Z", "2027-02-07T10:00:00Z"],
        ["6m", "2026-11-07T10:00:00Z", "2027-05-07T10:00:00Z"],
        ["1y", "2026-11-07T10:00:00Z", "2027-11-07T10:00:00Z"]
    ] as const)("%s from %s is %s", (preset, from, expected) => {
        expect(presetExpiryTime(preset, at(from))).toBe(expected);
    });

    it("crosses a year boundary for months", () => {
        expect(presetExpiryTime("3m", at("2026-11-30T00:00:00Z"))).toBe("2027-02-28T00:00:00Z");
        expect(presetExpiryTime("1m", at("2026-12-15T00:00:00Z"))).toBe("2027-01-15T00:00:00Z");
    });

    it("clamps 31 January plus one month to the end of February (common year)", () => {
        expect(presetExpiryTime("1m", at("2027-01-31T12:00:00Z"))).toBe("2027-02-28T12:00:00Z");
    });

    it("clamps to 29 February in a leap year", () => {
        expect(presetExpiryTime("1m", at("2028-01-31T12:00:00Z"))).toBe("2028-02-29T12:00:00Z");
    });

    it("clamps 31 August plus six months to the end of February", () => {
        expect(presetExpiryTime("6m", at("2027-08-31T00:00:00Z"))).toBe("2028-02-29T00:00:00Z");
        expect(presetExpiryTime("6m", at("2026-08-31T00:00:00Z"))).toBe("2027-02-28T00:00:00Z");
    });

    it("adds one year from 29 February to 28 February in a common year", () => {
        expect(presetExpiryTime("1y", at("2028-02-29T06:00:00Z"))).toBe("2029-02-28T06:00:00Z");
    });

    it("keeps the time of day in UTC and drops fractions of a second", () => {
        expect(presetExpiryTime("1w", at("2026-11-07T23:59:59.750Z"))).toBe("2026-11-14T23:59:59Z");
    });

    it("produces the server format for every preset", () => {
        for (const preset of EXPIRY_PRESETS) {
            expect(isExpiryTime(presetExpiryTime(preset, NOW))).toBe(true);
        }
    });

    it("throws for an unknown preset", () => {
        expect(() => presetExpiryTime("2y" as never, NOW)).toThrow(RangeError);
    });

    it("throws for a non-finite now", () => {
        expect(() => presetExpiryTime("1w", Number.NaN)).toThrow(RangeError);
    });
});

describe("expiryDtoValue", () => {
    it("omits the member for keep and for no change", () => {
        expect(expiryDtoValue({ kind: "keep" })).toBeUndefined();
        expect(expiryDtoValue(undefined)).toBeUndefined();
    });

    it("sends an empty string for never", () => {
        expect(expiryDtoValue({ kind: "never" })).toBe("");
    });

    it("sends the ISO string for a set expiry", () => {
        expect(expiryDtoValue({ kind: "iso", iso: "2027-11-07T10:00:00Z" })).toBe("2027-11-07T10:00:00Z");
    });

    it.each(["2027-11-07", "2027-11-07T10:00:00.000Z", "not a date", "2027-02-30T00:00:00Z"])(
        "refuses an ISO value in the wrong form: %s",
        value => {
            expect(() => expiryDtoValue({ kind: "iso", iso: value })).toThrow(RangeError);
        }
    );
});

describe("choices and changes", () => {
    it("maps each choice to a change", () => {
        expect(expiryChangeForChoice("keep", NOW)).toEqual({ kind: "keep" });
        expect(expiryChangeForChoice("never", NOW)).toEqual({ kind: "never" });
        expect(expiryChangeForChoice("1m", NOW)).toEqual({
            kind: "iso",
            iso: "2026-12-07T10:00:00Z",
            preset: "1m"
        });
    });

    it("maps a change back to its choice", () => {
        expect(choiceForExpiryChange(undefined)).toBe("keep");
        expect(choiceForExpiryChange({ kind: "keep" })).toBe("keep");
        expect(choiceForExpiryChange({ kind: "never" })).toBe("never");
        expect(choiceForExpiryChange({ kind: "iso", iso: "2027-01-01T00:00:00Z", preset: "1y" })).toBe("1y");
    });

    it("shows an ISO change without a preset name as keep", () => {
        expect(choiceForExpiryChange({ kind: "iso", iso: "2027-01-01T00:00:00Z" })).toBe("keep");
    });

    it("round-trips every preset through the change and the DTO value", () => {
        for (const preset of EXPIRY_PRESETS) {
            const change = expiryChangeForChoice(preset, NOW);
            expect(choiceForExpiryChange(change)).toBe(preset);
            expect(expiryDtoValue(change)).toBe(presetExpiryTime(preset, NOW));
        }
    });
});

describe("nextLocalMidnight", () => {
    let tzBefore: string | undefined;
    beforeEach(() => {
        tzBefore = process.env.TZ;
    });
    afterEach(() => {
        process.env.TZ = tzBefore;
    });

    it("is the next local midnight in UTC", () => {
        process.env.TZ = "UTC";
        expect(nextLocalMidnight(iso("2026-11-07T10:00:00Z"))).toBe(iso("2026-11-08T00:00:00Z"));
    });

    it("is the following midnight when now is exactly local midnight", () => {
        process.env.TZ = "UTC";
        expect(nextLocalMidnight(iso("2026-11-07T00:00:00Z"))).toBe(iso("2026-11-08T00:00:00Z"));
    });

    it("uses the local day, so the local midnight is in the local zone", () => {
        process.env.TZ = "Asia/Tokyo";
        // 10:00 UTC is 19:00 in Tokyo, so the local midnight is 05:00 UTC the next day
        expect(nextLocalMidnight(iso("2026-11-07T10:00:00Z"))).toBe(iso("2026-11-07T15:00:00Z"));
    });

    it("handles the day the clocks go back (25 hours long) in London", () => {
        process.env.TZ = "Europe/London";
        // 2026-10-25 clocks go back at 02:00 BST. Local midnight of 25 October is 23:00 UTC on 24 October.
        const now = iso("2026-10-25T00:30:00+01:00");
        const next = nextLocalMidnight(now);
        expect(next - now).toBe(24.5 * 60 * 60 * 1000);
        expect(new Date(next).getHours()).toBe(0);
    });

    it("handles the day the clocks go forward (23 hours long) in London", () => {
        process.env.TZ = "Europe/London";
        const now = iso("2026-03-29T00:30:00Z");
        const next = nextLocalMidnight(now);
        expect(next - now).toBe(22.5 * 60 * 60 * 1000);
        expect(new Date(next).getHours()).toBe(0);
    });

    it("throws for a non-finite now", () => {
        expect(() => nextLocalMidnight(Number.NaN)).toThrow(RangeError);
    });
});

describe("snoozes", () => {
    const key = expiryKey("personal.kdbx", "ZW50cnk=");

    it("builds the key from the file name and uuid", () => {
        expect(key).toBe("personal.kdbx|ZW50cnk=");
    });

    it("is snoozed while the time is in the future", () => {
        expect(isSnoozed({ [key]: NOW + 1000 }, key, NOW)).toBe(true);
    });

    it("is not snoozed once the time has passed, or exactly at it", () => {
        expect(isSnoozed({ [key]: NOW }, key, NOW)).toBe(false);
        expect(isSnoozed({ [key]: NOW - 1 }, key, NOW)).toBe(false);
    });

    it("is not snoozed for a missing key, a missing map, or a non-number", () => {
        expect(isSnoozed({}, key, NOW)).toBe(false);
        expect(isSnoozed(undefined, key, NOW)).toBe(false);
        expect(isSnoozed(null, key, NOW)).toBe(false);
        expect(isSnoozed({ [key]: "tomorrow" as unknown as number }, key, NOW)).toBe(false);
        expect(isSnoozed({ [key]: Number.NaN }, key, NOW)).toBe(false);
    });

    it("does not treat inherited properties as snoozes", () => {
        expect(isSnoozed({}, "toString", NOW)).toBe(false);
    });

    it("prunes ended snoozes and non-numeric values, without changing the input", () => {
        const input = { a: NOW + 5, b: NOW - 5, c: "x" as unknown as number, d: NOW + 9 };
        expect(pruneSnoozes(input, NOW)).toEqual({ a: NOW + 5, d: NOW + 9 });
        expect(input).toHaveProperty("b");
    });

    it("keeps the latest snoozes when there are too many", () => {
        const input: Record<string, number> = {};
        for (let i = 0; i < MAX_SNOOZES + 10; i++) input[`k${i}`] = NOW + i + 1;
        const pruned = pruneSnoozes(input, NOW);
        expect(Object.keys(pruned)).toHaveLength(MAX_SNOOZES);
        expect(pruned).toHaveProperty(`k${MAX_SNOOZES + 9}`);
        expect(pruned).not.toHaveProperty("k0");
    });

    it("handles undefined input", () => {
        expect(pruneSnoozes(undefined, NOW)).toEqual({});
    });
});

describe("readReminderDays", () => {
    it.each([
        [undefined, 7],
        [null, 7],
        ["", 7],
        ["abc", 7],
        [Number.NaN, 7],
        [Infinity, 7],
        [0, 0],
        [-5, 0],
        [7, 7],
        ["14", 14],
        [7.6, 8],
        [365, 365],
        [366, 365],
        [100000, 365]
    ])("reads %j as %i", (value, days) => {
        expect(readReminderDays(value)).toBe(days);
    });
});

describe("readExpiredEntriesMode", () => {
    it.each([
        ["hide", "hide"],
        ["remind", "remind"],
        [undefined, "remind"],
        ["HIDE", "remind"],
        [1, "remind"]
    ])("reads %j as %s", (value, mode) => {
        expect(readExpiredEntriesMode(value)).toBe(mode);
    });
});

describe("isHiddenByExpiry", () => {
    const expired = { expiryTime: "2020-01-01T00:00:00Z" };
    const soon = { expiryTime: "2026-11-08T10:00:00Z" };
    const never = {};

    it("hides an expired entry in hide mode only", () => {
        expect(isHiddenByExpiry(expired, "hide", NOW)).toBe(true);
        expect(isHiddenByExpiry(expired, "remind", NOW)).toBe(false);
    });

    it("never hides an entry that is about to expire", () => {
        expect(isHiddenByExpiry(soon, "hide", NOW)).toBe(false);
    });

    it("never hides an entry without an expiry, or a missing entry", () => {
        expect(isHiddenByExpiry(never, "hide", NOW)).toBe(false);
        expect(isHiddenByExpiry(undefined, "hide", NOW)).toBe(false);
        expect(isHiddenByExpiry(null, "hide", NOW)).toBe(false);
    });

    it("hides an entry that expired exactly now", () => {
        expect(isHiddenByExpiry({ expiryTime: "2026-11-07T10:00:00Z" }, "hide", NOW)).toBe(true);
    });

    it("works on an entry summary shape, which has the same member", () => {
        const summary = { expiryTime: "2020-01-01T00:00:00Z", title: "Bank", uuid: "x" };
        expect(isHiddenByExpiry(summary, "hide", NOW)).toBe(true);
    });
});

describe("day constant", () => {
    it("is 24 hours in milliseconds", () => {
        expect(DAY_MS).toBe(86400000);
    });
});
