import { describe, expect, it } from "vitest";
import { ContextTargetRegistry, CONTEXT_TARGET_TTL_MS } from "../background/contextTarget";

function clockAt(start: number) {
    let t = start;
    return {
        now: () => t,
        advance: (ms: number) => {
            t += ms;
        }
    };
}

describe("ContextTargetRegistry", () => {
    it("returns the recorded target once, for its tab, then nothing", () => {
        const clock = clockAt(1000);
        const registry = new ContextTargetRegistry(clock.now);
        registry.set({ tabId: 7, frameId: 3 });
        expect(registry.consume(7)).toEqual({ tabId: 7, frameId: 3 });
        expect(registry.consume(7)).toBeNull();
    });

    it("returns null when nothing was recorded", () => {
        const registry = new ContextTargetRegistry(clockAt(0).now);
        expect(registry.consume(1)).toBeNull();
    });

    it("does not hand the target to another tab, and keeps it for its own tab", () => {
        const registry = new ContextTargetRegistry(clockAt(0).now);
        registry.set({ tabId: 7, frameId: 3 });
        expect(registry.consume(8)).toBeNull();
        expect(registry.consume(7)).toEqual({ tabId: 7, frameId: 3 });
    });

    it("expires after the time to live, and not before", () => {
        const clock = clockAt(0);
        const registry = new ContextTargetRegistry(clock.now);
        registry.set({ tabId: 1, frameId: 0 });
        clock.advance(CONTEXT_TARGET_TTL_MS - 1);
        expect(registry.consume(1)).toEqual({ tabId: 1, frameId: 0 });

        registry.set({ tabId: 1, frameId: 2 });
        clock.advance(CONTEXT_TARGET_TTL_MS);
        expect(registry.consume(1)).toBeNull();
    });

    it("uses 60 seconds by default", () => {
        expect(CONTEXT_TARGET_TTL_MS).toBe(60000);
        const clock = clockAt(0);
        const registry = new ContextTargetRegistry(clock.now);
        registry.set({ tabId: 1, frameId: 0 });
        clock.advance(59999);
        expect(registry.consume(1)).not.toBeNull();
        registry.set({ tabId: 1, frameId: 0 });
        clock.advance(60000);
        expect(registry.consume(1)).toBeNull();
    });

    it("a new set replaces the old target and restarts its time to live", () => {
        const clock = clockAt(0);
        const registry = new ContextTargetRegistry(clock.now, 1000);
        registry.set({ tabId: 1, frameId: 1 });
        clock.advance(900);
        registry.set({ tabId: 2, frameId: 5 });
        clock.advance(900);
        expect(registry.consume(1)).toBeNull();
        expect(registry.consume(2)).toEqual({ tabId: 2, frameId: 5 });
    });

    it("clear removes the target", () => {
        const registry = new ContextTargetRegistry(clockAt(0).now);
        registry.set({ tabId: 1, frameId: 0 });
        registry.clear();
        expect(registry.consume(1)).toBeNull();
    });

    it("stores a copy, so later changes to the argument do not change the target", () => {
        const registry = new ContextTargetRegistry(clockAt(0).now);
        const target = { tabId: 4, frameId: 4 };
        registry.set(target);
        target.frameId = 99;
        expect(registry.consume(4)).toEqual({ tabId: 4, frameId: 4 });
    });
});
