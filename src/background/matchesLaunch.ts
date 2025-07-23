// Remembers that the popup was just opened from a page's login field icon, and which frame's matching
// entries it should show. The popup asks for this record once, as it starts. One slot, one-shot, short
// lived: a popup that the user opens by hand later must not show another frame's matches.
// No kee import here, so the logic can be tested on its own.

export const MATCHES_LAUNCH_TTL_MS = 10000;

export interface MatchesLaunch {
    tabId: number;
    frameId: number;
}

interface PendingLaunch extends MatchesLaunch {
    expiresAt: number;
}

export class MatchesLaunchRegistry {
    private pending: PendingLaunch | null = null;

    // now is injectable so that expiry can be tested without waiting.
    constructor(
        private now: () => number = () => Date.now(),
        private ttlMs: number = MATCHES_LAUNCH_TTL_MS
    ) {}

    // Replaces any earlier launch.
    begin(tabId: number, frameId: number): void {
        this.pending = { tabId, frameId, expiresAt: this.now() + this.ttlMs };
    }

    // Returns and clears the launch. Null when there is none, it has expired, or it is for another
    // tab. Any launch found is cleared, whatever the answer.
    consume(tabId: number): MatchesLaunch | null {
        const launch = this.pending;
        this.pending = null;
        if (!launch || launch.tabId !== tabId || this.now() >= launch.expiresAt) return null;
        return { tabId: launch.tabId, frameId: launch.frameId };
    }

    clear(): void {
        this.pending = null;
    }
}

export const matchesLaunches = new MatchesLaunchRegistry();
