// How long the toolbar action waits for a burst of match changes to settle before it updates.
export const BROWSER_ACTION_UPDATE_DELAY_MS = 250;

// The badge has room for about four characters.
const MAX_BADGE_COUNT = 99;

// The badge text for the number of entries matched in the foreground tab: empty when there are none.
export function matchedEntriesBadgeText(count: number): string {
    if (!(count > 0)) return "";
    return count > MAX_BADGE_COUNT ? MAX_BADGE_COUNT + "+" : count.toString();
}
