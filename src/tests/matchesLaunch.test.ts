import { describe, expect, it } from "vitest";
import { MATCHES_LAUNCH_TTL_MS, MatchesLaunchRegistry } from "../background/matchesLaunch";

function setup() {
    let now = 1000;
    const registry = new MatchesLaunchRegistry(() => now, MATCHES_LAUNCH_TTL_MS);
    return { registry, advance: (ms: number) => (now += ms) };
}

describe("MatchesLaunchRegistry", () => {
    it("returns a launch for its tab once and then nothing", () => {
        const { registry } = setup();
        registry.begin(3, 7);
        expect(registry.consume(3)).toEqual({ tabId: 3, frameId: 7 });
        expect(registry.consume(3)).toBeNull();
    });

    it("has nothing to consume before a launch begins", () => {
        const { registry } = setup();
        expect(registry.consume(3)).toBeNull();
    });

    it("returns null for another tab and clears the launch", () => {
        const { registry } = setup();
        registry.begin(3, 7);
        expect(registry.consume(4)).toBeNull();
        expect(registry.consume(3)).toBeNull();
    });

    it("returns null once the launch has expired", () => {
        const { registry, advance } = setup();
        registry.begin(3, 7);
        advance(MATCHES_LAUNCH_TTL_MS);
        expect(registry.consume(3)).toBeNull();
    });

    it("still returns a launch just before it expires", () => {
        const { registry, advance } = setup();
        registry.begin(3, 7);
        advance(MATCHES_LAUNCH_TTL_MS - 1);
        expect(registry.consume(3)).toEqual({ tabId: 3, frameId: 7 });
    });

    it("keeps only the latest launch when one replaces an earlier one", () => {
        const { registry } = setup();
        registry.begin(3, 7);
        registry.begin(5, 9);
        expect(registry.consume(3)).toBeNull();
        expect(registry.consume(5)).toBeNull();
    });

    it("forgets the launch when cleared", () => {
        const { registry } = setup();
        registry.begin(3, 7);
        registry.clear();
        expect(registry.consume(3)).toBeNull();
    });
});
