import { describe, expect, it, vi } from "vitest";
import {
    waitUntil,
    GENERATOR_LAUNCH_TTL_MS,
    GeneratorLaunchRegistry,
    NO_GENERATOR_TARGET
} from "../background/generatorLaunch";

function setup(replyTimeoutMs = 50) {
    let now = 1000;
    const registry = new GeneratorLaunchRegistry(() => now, GENERATOR_LAUNCH_TTL_MS, replyTimeoutMs);
    return { registry, advance: (ms: number) => (now += ms) };
}

describe("GeneratorLaunchRegistry", () => {
    it("has nothing to consume until a launch begins, and a launch is consumed once", async () => {
        const { registry } = setup();
        expect(await registry.consume()).toBeNull();
        registry.begin(3);
        expect(await registry.consume()).toEqual({ tabId: 3, frameId: undefined, target: NO_GENERATOR_TARGET });
        expect(await registry.consume()).toBeNull();
    });

    it("passes on the page's answer from the frame that was asked", async () => {
        const { registry } = setup();
        registry.begin(3, 2);
        registry.answerReceived(3, 2, { canInsert: true, passwordRules: "minlength: 8;" });
        expect(await registry.consume()).toEqual({
            tabId: 3,
            frameId: 2,
            target: { canInsert: true, passwordRules: "minlength: 8;" }
        });
    });

    it("waits for an answer that arrives after the popup asked", async () => {
        const { registry } = setup(1000);
        registry.begin(3, 0);
        const pending = registry.consume();
        registry.answerReceived(3, 0, { canInsert: true });
        expect(await pending).toEqual({ tabId: 3, frameId: 0, target: { canInsert: true } });
    });

    it("ignores an answer from another tab or frame", async () => {
        const { registry } = setup();
        registry.begin(3, 2);
        registry.answerReceived(4, 2, { canInsert: true });
        registry.answerReceived(3, 1, { canInsert: true });
        expect((await registry.consume())?.target).toEqual(NO_GENERATOR_TARGET);
    });

    it("cannot insert when the page never answers", async () => {
        vi.useFakeTimers();
        try {
            const { registry } = setup(50);
            registry.begin(3, 0);
            const pending = registry.consume();
            await vi.advanceTimersByTimeAsync(60);
            expect((await pending)?.target).toEqual(NO_GENERATOR_TARGET);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps only what the generator needs from an answer", async () => {
        const { registry } = setup();
        registry.begin(3, 0);
        registry.answerReceived(3, 0, {
            canInsert: true,
            passwordRules: 42,
            extra: "x"
        } as any);
        expect((await registry.consume())?.target).toEqual({ canInsert: true });

        registry.begin(3, 0);
        registry.answerReceived(3, 0, { canInsert: "yes" } as any);
        expect((await registry.consume())?.target).toEqual(NO_GENERATOR_TARGET);
    });

    it("forgets a launch that nobody asked for in time", async () => {
        const { registry, advance } = setup();
        registry.begin(3, 0);
        registry.answerReceived(3, 0, { canInsert: true });
        advance(GENERATOR_LAUNCH_TTL_MS + 1);
        expect(await registry.consume()).toBeNull();
    });

    it("a new launch replaces the earlier one, and clear forgets it", async () => {
        const { registry } = setup();
        registry.begin(3, 0);
        registry.begin(5);
        expect((await registry.consume())?.tabId).toBe(5);
        registry.begin(3, 0);
        registry.clear();
        expect(await registry.consume()).toBeNull();
    });
});

describe("waitUntil", () => {
    it("resolves true at once when the condition already holds", async () => {
        expect(await waitUntil(() => true, 1000)).toBe(true);
    });

    it("resolves true as soon as the condition starts to hold", async () => {
        let ready = false;
        setTimeout(() => (ready = true), 30);
        expect(await waitUntil(() => ready, 2000, 10)).toBe(true);
    });

    it("resolves false when the condition never holds in time", async () => {
        const started = Date.now();
        expect(await waitUntil(() => false, 60, 10)).toBe(false);
        expect(Date.now() - started).toBeLessThan(1000);
    });
});
