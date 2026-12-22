import { Entry } from "../common/model/Entry";
import { ExpiredEntriesMode, isHiddenByExpiry } from "../common/expiry";
import { withoutPasskeyOnly } from "./passkeyOnlyEntries";
import type { NetworkAuthEntryView } from "../common/networkAuthMessages";

export type { NetworkAuthEntryView } from "../common/networkAuthMessages";

// Entries usable for network auth: they have a username field and a password field, and they are
// not hidden by the expiry mode.
export function usableNetworkAuthEntries(
    entries: Entry[] | null | undefined,
    expiredEntriesMode: ExpiredEntriesMode,
    now: number
): Entry[] {
    if (!entries) return [];
    return withoutPasskeyOnly(entries).filter(
        entry =>
            Entry.getUsernameField(entry) &&
            Entry.getPasswordField(entry) &&
            !isHiddenByExpiry(entry, expiredEntriesMode, now)
    );
}

// Entries whose httpRealm matches the realm come first. Other entries keep their original order.
// Returns a new array; the input is not changed.
export function sortByRealm(entries: Entry[], realm: string): Entry[] {
    return [...entries].sort(
        (a, b) => Number(b.httpRealm === realm) - Number(a.httpRealm === realm)
    );
}

// Display-only rows. MUST NOT contain any password or any other field value except the username.
export function toEntryViews(entries: Entry[]): NetworkAuthEntryView[] {
    return entries.map((entry, index) => ({
        index,
        title: entry.title,
        username: Entry.getUsernameField(entry)?.value ?? "",
        dbName: entry.database?.name ?? "",
        groupPath: entry.parentGroup?.path ?? "",
        iconImageData: entry.icon?.iconImageData ?? ""
    }));
}
