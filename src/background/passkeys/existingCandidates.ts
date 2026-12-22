// Ranking of the entries a passkey can be added to (F2, PASSKEYS_V2_PLAN 4.2). Pure: no browser APIs.

export const EXISTING_MAX = 5;

// The entry the sign-in flow filled or the user picked in this tab, if any.
export interface FlowEntryRef {
    uuid: string;
    dbFileName: string;
}

export interface ExistingItem {
    entryUuid: string;
    dbFileName: string;
    username: string;
}

// Case-insensitive username equality. An empty username never matches: two blank names are no evidence
// that an entry belongs to this account.
export function sameUsername(a: string, b: string): boolean {
    return a !== "" && a.toLowerCase() === b.toLowerCase();
}

// Ranks the candidates: the flow entry first, then entries whose username matches the account being
// registered, then the rest. The order within each group is kept. At most EXISTING_MAX are kept.
export function rankExisting<T extends ExistingItem>(items: T[], flow: FlowEntryRef | undefined, userName: string): T[] {
    const rank = (item: T): number => {
        if (flow && item.entryUuid === flow.uuid && item.dbFileName === flow.dbFileName) return 0;
        return sameUsername(item.username, userName) ? 1 : 2;
    };
    return items
        .map((item, position) => ({ item, position, rank: rank(item) }))
        .sort((a, b) => a.rank - b.rank || a.position - b.position)
        .slice(0, EXISTING_MAX)
        .map(x => x.item);
}

// The index of the one listed entry whose username is the account's username, or -1 when there is no
// such entry or more than one (the dialog then has no default and the user picks).
export function defaultExistingIndexOf(usernames: string[], userName: string): number {
    const matches = usernames.flatMap((u, index) => (sameUsername(u, userName) ? [index] : []));
    return matches.length === 1 ? matches[0] : -1;
}
