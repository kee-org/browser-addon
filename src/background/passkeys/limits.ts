// Rate limits and anti-nag suppression (PASSKEYS_PLAN 9.5). In memory only; a worker restart resets them.
// Pure apart from the clock value passed in by the caller.

export const BEGIN_PER_TAB_WINDOW_MS = 10000;
export const BEGIN_PER_TAB_MAX = 6;
export const BEGIN_PER_ORIGIN_WINDOW_MS = 60000;
export const BEGIN_PER_ORIGIN_MAX = 20;
export const DECLINE_WINDOW_MS = 60000;
export const DECLINE_MAX = 3;
export const SUPPRESSION_MS = 300000;

function pruned(times: number[], now: number, windowMs: number): number[] {
    return times.filter(t => now - t < windowMs);
}

export class RequestLimiter {
    private tabBegins = new Map<number, number[]>();
    private originBegins = new Map<string, number[]>();
    private declines = new Map<string, number[]>();
    private suppressedUntil = new Map<string, number>();

    // Records a begin when both limits allow it, and returns true. Returns false (recording nothing) otherwise.
    allowBegin(tabId: number, origin: string, now: number): boolean {
        const tab = pruned(this.tabBegins.get(tabId) ?? [], now, BEGIN_PER_TAB_WINDOW_MS);
        const site = pruned(this.originBegins.get(origin) ?? [], now, BEGIN_PER_ORIGIN_WINDOW_MS);
        if (tab.length >= BEGIN_PER_TAB_MAX || site.length >= BEGIN_PER_ORIGIN_MAX) return false;
        tab.push(now);
        site.push(now);
        this.tabBegins.set(tabId, tab);
        this.originBegins.set(origin, site);
        return true;
    }

    // Records a cancel, close or timeout of a consent window. Three in a minute suppresses the origin.
    noteDecline(origin: string, now: number): void {
        const recent = pruned(this.declines.get(origin) ?? [], now, DECLINE_WINDOW_MS);
        recent.push(now);
        if (recent.length >= DECLINE_MAX) {
            this.suppressedUntil.set(origin, now + SUPPRESSION_MS);
            this.declines.delete(origin);
        } else {
            this.declines.set(origin, recent);
        }
    }

    isSuppressed(origin: string, now: number): boolean {
        return (this.suppressedUntil.get(origin) ?? 0) > now;
    }
}
