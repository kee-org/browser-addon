// Which entries the expiry notice in the popup talks about, and in what order. Pure, so it can be
// unit tested without rendering the component (see KeeExpiryNotice.vue).
import {
    type ExpiredEntriesMode,
    type ExpiryStatus,
    expiryKey,
    expiryStatus,
    isSnoozed
} from "../common/expiry";
import { expiryChip } from "../common/expiryDisplay";
import { firstHttpUrl } from "./changePasswordFlow";

// How many entries the notice lists before "and N more".
export const EXPIRY_NOTICE_MAX_LISTED = 3;

// An entry the notice may mention: from the matched logins or the saved logins for the site.
export interface NoticeCandidate {
    dbFileName: string;
    uuid: string;
    title: string;
    expiryTime?: string;
    urls: string[];
}

export interface NoticeItem {
    key: string;
    title: string;
    expiryTime: string;
    status: ExpiryStatus;
    statusText: string;
    // The http(s) URL the Change password button opens, or null when there is none.
    changeUrl: string | null;
}

export interface NoticeOptions {
    mode: ExpiredEntriesMode;
    reminderDays: number;
    snoozes: Record<string, number>;
    now: number;
}

// The entries to report: expired or expiring soon, not snoozed, and not repeated. The first
// candidate with a key wins, so pass the matched logins before the site entries. Most urgent first.
// Nothing is reported in "hide" mode, where expired entries are not shown at all.
export function expiryNoticeItems(
    candidates: NoticeCandidate[],
    options: NoticeOptions
): NoticeItem[] {
    if (options.mode === "hide") return [];
    const seen = new Set<string>();
    const items: NoticeItem[] = [];
    for (const candidate of candidates) {
        const key = expiryKey(candidate.dbFileName, candidate.uuid);
        if (seen.has(key)) continue;
        seen.add(key);

        const status = expiryStatus(candidate.expiryTime, options.now, options.reminderDays);
        if (status.state !== "expired" && status.state !== "soon") continue;
        if (isSnoozed(options.snoozes, key, options.now)) continue;

        items.push({
            key,
            title: candidate.title,
            expiryTime: candidate.expiryTime,
            status,
            statusText: expiryChip(status)?.text ?? "",
            changeUrl: firstHttpUrl(candidate.urls)
        });
    }
    items.sort((a, b) => Date.parse(a.expiryTime) - Date.parse(b.expiryTime));
    return items;
}
