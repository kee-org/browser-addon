// The field that the generator's Insert button writes to: the tab and frame that the browser
// reported for the click (context menu) or the focus (keyboard command). One slot, one-shot.
// Nothing here comes from page script.

export const CONTEXT_TARGET_TTL_MS = 60000;

export interface ContextTarget {
    tabId: number;
    frameId: number;
}

export class ContextTargetRegistry {
    private target: ContextTarget | null = null;
    private expiresAt = 0;

    // now is injectable so that expiry can be tested without waiting.
    constructor(
        private now: () => number = () => Date.now(),
        private ttlMs: number = CONTEXT_TARGET_TTL_MS
    ) {}

    // Replaces any earlier target. The target lives for ttlMs from now.
    set(target: ContextTarget): void {
        this.target = { tabId: target.tabId, frameId: target.frameId };
        this.expiresAt = this.now() + this.ttlMs;
    }

    // Returns and clears the target, but only for the tab it was recorded in. Null when there is
    // none, it has expired, or it belongs to another tab (which is then left in place).
    consume(tabId: number): ContextTarget | null {
        const target = this.target;
        if (!target) return null;
        if (this.now() >= this.expiresAt) {
            this.clear();
            return null;
        }
        if (target.tabId !== tabId) return null;
        this.clear();
        return target;
    }

    clear(): void {
        this.target = null;
        this.expiresAt = 0;
    }
}

export const contextTargets = new ContextTargetRegistry();
