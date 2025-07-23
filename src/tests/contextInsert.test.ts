import { describe, expect, it, vi } from "vitest";
import { ContextTargetRegistry } from "../background/contextTarget";
import { ContextInserter, isKeeExtensionSender } from "../background/contextInsert";
import { Action } from "../common/Action";

const SECRET = "SECRET-GENERATED-77aa";
const EXT = "chrome-extension://abcdefghijklmnop/";

function setup(opts: { target?: { tabId: number; frameId: number } | null; port?: boolean; timeoutMs?: number } = {}) {
    const registry = new ContextTargetRegistry(() => 0);
    if (opts.target !== null) registry.set(opts.target ?? { tabId: 5, frameId: 2 });
    const postMessage = vi.fn();
    const port = opts.port === false ? undefined : { postMessage };
    const inserter = new ContextInserter(registry, () => port, opts.timeoutMs ?? 50);
    return { registry, inserter, postMessage };
}

describe("ContextInserter", () => {
    it("reports no-target and sends nothing when no target was recorded", async () => {
        const { inserter, postMessage } = setup({ target: null });
        expect(await inserter.insert(5, SECRET)).toBe("no-target");
        expect(postMessage).not.toHaveBeenCalled();
    });

    it("reports no-target for a target recorded in another tab", async () => {
        const { inserter, postMessage } = setup({ target: { tabId: 9, frameId: 0 } });
        expect(await inserter.insert(5, SECRET)).toBe("no-target");
        expect(postMessage).not.toHaveBeenCalled();
    });

    it("reports no-target when the frame has no port any more", async () => {
        const { inserter } = setup({ port: false });
        expect(await inserter.insert(5, SECRET)).toBe("no-target");
    });

    it("rejects an empty or non-string value without consuming the target", async () => {
        const { inserter, registry } = setup();
        expect(await inserter.insert(5, "")).toBe("failed");
        expect(await inserter.insert(5, undefined as unknown as string)).toBe("failed");
        expect(registry.consume(5)).toEqual({ tabId: 5, frameId: 2 });
    });

    it("sends the value to the target frame only, and resolves with the page's answer", async () => {
        const { inserter, postMessage, registry } = setup();
        const pending = inserter.insert(5, SECRET);
        expect(postMessage).toHaveBeenCalledWith({ action: Action.FillContextTarget, value: SECRET });
        inserter.replyReceived("filled");
        expect(await pending).toBe("filled");
        // One-shot: the target was consumed.
        expect(registry.consume(5)).toBeNull();
    });

    it("passes through a not-fillable answer", async () => {
        const { inserter } = setup();
        const pending = inserter.insert(5, SECRET);
        inserter.replyReceived("not-fillable");
        expect(await pending).toBe("not-fillable");
    });

    it("fails when the page does not answer in time", async () => {
        vi.useFakeTimers();
        try {
            const { inserter } = setup({ timeoutMs: 3000 });
            const pending = inserter.insert(5, SECRET);
            vi.advanceTimersByTime(3000);
            expect(await pending).toBe("failed");
        } finally {
            vi.useRealTimers();
        }
    });

    it("fails when posting to the frame throws", async () => {
        const registry = new ContextTargetRegistry(() => 0);
        registry.set({ tabId: 5, frameId: 2 });
        const inserter = new ContextInserter(registry, () => ({
            postMessage: () => {
                throw new Error("disconnected");
            }
        }));
        expect(await inserter.insert(5, SECRET)).toBe("failed");
    });

    it("ignores a late answer when nothing is pending", () => {
        const { inserter } = setup();
        expect(() => inserter.replyReceived("filled")).not.toThrow();
    });
});

describe("isKeeExtensionSender", () => {
    it("accepts a URL under the extension's own origin", () => {
        expect(isKeeExtensionSender(EXT + "dist/popup/index.html", EXT)).toBe(true);
    });

    it("rejects a web page, a content script's page URL, and a missing URL", () => {
        expect(isKeeExtensionSender("https://example.com/login", EXT)).toBe(false);
        expect(isKeeExtensionSender("https://example.com/chrome-extension://abcdefghijklmnop/x", EXT)).toBe(false);
        expect(isKeeExtensionSender(undefined, EXT)).toBe(false);
    });
});
