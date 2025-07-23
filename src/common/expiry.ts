// Entry expiry: status, presets, the value written to KeePassRPC, and the reminder snoozes.
// Pure functions only (no chrome, no models) so they can be unit tested and used from any context.
//
// Times are epoch milliseconds, and expiry times are ISO 8601 UTC strings in the exact form the
// server sends and accepts: yyyy-MM-ddTHH:mm:ssZ (see model/README.md).

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_REMINDER_DAYS = 7;
export const MAX_REMINDER_DAYS = 365;
// The snoozes are stored in configuration, so the map is kept small.
export const MAX_SNOOZES = 200;

export type ExpiredEntriesMode = "remind" | "hide";
export type ExpiryState = "none" | "ok" | "soon" | "expired";

export interface ExpiryStatus {
    state: ExpiryState;
    // Calendar days in UTC from today to the expiry date: 0 is the same UTC date, 1 is the next
    // one, and a negative value is an earlier date. 0 when the entry has no usable expiry.
    daysFromNow: number;
}

// The presets offered in the save view, in the order they are listed.
export const EXPIRY_PRESETS = ["1w", "2w", "1m", "3m", "6m", "1y"] as const;
export type ExpiryPreset = (typeof EXPIRY_PRESETS)[number];

// What the user chose for an entry's expiry on save. Undefined (or "keep") leaves the stored
// expiry alone on update, and the server is sent no expiryTime member at all.
export type ExpiryChange =
    | { kind: "keep" }
    | { kind: "never" }
    | { kind: "iso"; iso: string; preset?: ExpiryPreset };

// The choice as the save view shows it: the same as ExpiryChange, with the presets by name.
export type ExpiryChoice = "keep" | "never" | ExpiryPreset;

const PRESET_LENGTH: Record<ExpiryPreset, { days: number } | { months: number }> = {
    "1w": { days: 7 },
    "2w": { days: 14 },
    "1m": { months: 1 },
    "3m": { months: 3 },
    "6m": { months: 6 },
    "1y": { months: 12 }
};

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// The day index in UTC: days since 1970-01-01T00:00:00Z. Used for "today" and "tomorrow".
function utcDay(ms: number): number {
    return Math.floor(ms / DAY_MS);
}

// Status of an expiry time against `now`.
//
// - "none": no usable expiry (undefined, not a string, or not a date). Such entries never expire.
// - "expired": the expiry is at or before now.
// - "soon": the entry expires within `reminderDays` days after now (measured in exact time, so a
//   reminder window of 7 days ends 7 * 24 hours after now).
// - "ok": it expires later than that.
// daysFromNow counts UTC calendar days, not 24-hour periods, so an expiry late tonight UTC is
// "today" even though it is only a few hours away.
export function expiryStatus(
    expiryTime: string | undefined | null,
    now: number,
    reminderDays: number
): ExpiryStatus {
    const none: ExpiryStatus = { state: "none", daysFromNow: 0 };
    if (typeof expiryTime !== "string" || !Number.isFinite(now)) return none;
    const expiry = Date.parse(expiryTime);
    if (Number.isNaN(expiry)) return none;

    const daysFromNow = utcDay(expiry) - utcDay(now);
    if (expiry <= now) return { state: "expired", daysFromNow };
    if (expiry - now <= reminderDays * DAY_MS) return { state: "soon", daysFromNow };
    return { state: "ok", daysFromNow };
}

// The ISO 8601 UTC string the server uses, for an epoch time. Milliseconds are dropped (rounded
// down to the second).
export function formatExpiryTime(ms: number): string {
    if (!Number.isFinite(ms)) throw new RangeError("Cannot format an invalid time: " + ms);
    return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// Whether a string is in the exact form the server accepts (yyyy-MM-ddTHH:mm:ssZ) and is a real
// date. Used to check a value before it is sent.
export function isExpiryTime(value: unknown): value is string {
    if (typeof value !== "string" || !ISO_UTC.test(value)) return false;
    const ms = Date.parse(value);
    // Date.parse rolls an impossible day over (30 February becomes 2 March), so the value must
    // format back to exactly the same string.
    return !Number.isNaN(ms) && formatExpiryTime(ms) === value;
}

// The expiry for a preset, counted from `now`.
//
// Weeks are exact 7-day and 14-day periods. Months are calendar months in UTC: the day of the
// month is kept, or clamped to the last day of the target month (31 January plus 1 month is 28 or
// 29 February, and 31 August plus 6 months is 28 February or 29 February). The time of day is kept
// too, and fractions of a second are dropped.
//
// Throws RangeError for an unknown preset or a non-finite `now`.
export function presetExpiryTime(preset: ExpiryPreset, now: number): string {
    const length = PRESET_LENGTH[preset];
    if (!length) throw new RangeError("Unknown expiry preset: " + preset);
    if (!Number.isFinite(now)) throw new RangeError("Invalid time: " + now);
    const base = Math.floor(now / 1000) * 1000;
    if ("days" in length) return formatExpiryTime(base + length.days * DAY_MS);

    const from = new Date(base);
    // Day 1 of the target month, so the month arithmetic (including years) is done by Date.UTC.
    const firstOfTarget = new Date(
        Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + length.months, 1)
    );
    const year = firstOfTarget.getUTCFullYear();
    const month = firstOfTarget.getUTCMonth();
    // Day 0 of the month after the target is the last day of the target month.
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const day = Math.min(from.getUTCDate(), lastDay);
    return formatExpiryTime(
        Date.UTC(
            year,
            month,
            day,
            from.getUTCHours(),
            from.getUTCMinutes(),
            from.getUTCSeconds()
        )
    );
}

// The value of `expiryTime` in the DTO v2 AddEntry/UpdateEntry payload for a change:
// - undefined (keep, or no change): the member is left out, so UpdateEntry keeps the stored expiry.
// - "never": an empty string, which clears the expiry (the entry never expires).
// - an ISO string: the expiry is set to that time.
// Throws RangeError for an ISO value that is not in the server's exact form, so a bad value is
// never sent.
export function expiryDtoValue(change: ExpiryChange | undefined): string | undefined {
    if (!change || change.kind === "keep") return undefined;
    if (change.kind === "never") return "";
    if (!isExpiryTime(change.iso)) {
        throw new RangeError("Expiry must be an ISO 8601 UTC time (yyyy-MM-ddTHH:mm:ssZ): " + change.iso);
    }
    return change.iso;
}

// The change for a choice made in the save view, counted from `now`.
export function expiryChangeForChoice(choice: ExpiryChoice, now: number): ExpiryChange {
    if (choice === "keep") return { kind: "keep" };
    if (choice === "never") return { kind: "never" };
    return { kind: "iso", iso: presetExpiryTime(choice, now), preset: choice };
}

// The choice the save view shows for a change. A change without a preset name ("iso" from any
// other source) is shown as "keep", because the view has no way to name it.
export function choiceForExpiryChange(change: ExpiryChange | undefined): ExpiryChoice {
    if (!change || change.kind === "keep") return "keep";
    if (change.kind === "never") return "never";
    return change.preset ?? "keep";
}

// Local midnight at the end of the local day of `now`: the next time a snoozed notice returns.
// Uses the local time zone, so across a DST change the day can be 23 or 25 hours long.
export function nextLocalMidnight(now: number): number {
    if (!Number.isFinite(now)) throw new RangeError("Invalid time: " + now);
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    return next.getTime();
}

// Whether the entry key is snoozed at `now` (its snooze time is still in the future).
export function isSnoozed(
    snoozes: Record<string, number> | undefined | null,
    key: string,
    now: number
): boolean {
    if (!snoozes || !Object.prototype.hasOwnProperty.call(snoozes, key)) return false;
    const until = snoozes[key];
    return typeof until === "number" && Number.isFinite(until) && until > now;
}

// Drops snoozes that have ended, and non-numeric values. If more than `max` remain, keeps the ones
// that end latest. Returns a new object; the input is not changed.
export function pruneSnoozes(
    snoozes: Record<string, number> | undefined | null,
    now: number,
    max: number = MAX_SNOOZES
): Record<string, number> {
    const live = Object.entries(snoozes ?? {}).filter(
        ([, until]) => typeof until === "number" && Number.isFinite(until) && until > now
    );
    live.sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(live.slice(0, Math.max(0, max)));
}

// The key a snooze is stored under: the database file name and the entry's UUID.
export function expiryKey(dbFileName: string, uuid: string): string {
    return `${dbFileName}|${uuid}`;
}

// The reminder window from configuration, as a whole number of days from 0 to 365. Anything that
// is not a number (including a numeric string) is the default.
export function readReminderDays(value: unknown): number {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_REMINDER_DAYS;
    return Math.min(MAX_REMINDER_DAYS, Math.max(0, Math.round(n)));
}

// The mode from configuration. Only "hide" changes behaviour, so anything else is "remind".
export function readExpiredEntriesMode(value: unknown): ExpiredEntriesMode {
    return value === "hide" ? "hide" : "remind";
}

// Whether an entry must be left out of matching, search and the other lists in "hide" mode. Only
// an expired entry is hidden. Entries that are about to expire stay visible, with a notice.
export function isHiddenByExpiry(
    entry: { expiryTime?: string } | null | undefined,
    mode: ExpiredEntriesMode,
    now: number
): boolean {
    if (mode !== "hide" || !entry) return false;
    return expiryStatus(entry.expiryTime, now, 0).state === "expired";
}
