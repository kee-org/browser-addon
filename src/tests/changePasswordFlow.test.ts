import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    deliverChangePasswordResult,
    firstHttpUrl,
    isHttpUrl,
    requestChangePasswordAnswer,
    resolveChangePasswordTarget
} from "../popup/changePasswordFlow";
import type { AddonMessage } from "../common/AddonMessage";

const ENTRY = "https://example.com/login";

describe("firstHttpUrl and isHttpUrl", () => {
    it("picks the first http(s) URL and ignores others", () => {
        expect(firstHttpUrl(["androidapp://x", "ftp://a", "https://example.com/", "http://b"])).toBe(
            "https://example.com/"
        );
        expect(firstHttpUrl([])).toBeNull();
        expect(firstHttpUrl(undefined)).toBeNull();
        expect(firstHttpUrl(["javascript:alert(1)"])).toBeNull();
    });

    it("only accepts http and https", () => {
        expect(isHttpUrl("https://a.example/")).toBe(true);
        expect(isHttpUrl("http://a.example/")).toBe(true);
        expect(isHttpUrl("file:///etc/passwd")).toBe(false);
        expect(isHttpUrl("not a url")).toBe(false);
        expect(isHttpUrl(null)).toBe(false);
    });
});

describe("resolveChangePasswordTarget", () => {
    let sent: AddonMessage[];
    const send = (msg: AddonMessage) => {
        sent.push(msg);
    };

    beforeEach(() => {
        vi.useFakeTimers();
        sent = [];
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("opens the change-password page when the background found one", async () => {
        const promise = resolveChangePasswordTarget(ENTRY, { send });
        expect(sent).toEqual([
            expect.objectContaining({ action: "findChangePasswordUrl", url: ENTRY })
        ]);
        deliverChangePasswordResult({ changePasswordUrl: "https://example.com/pw" });
        expect(await promise).toBe("https://example.com/pw");
    });

    it("falls back to the entry URL when no page is found", async () => {
        const promise = resolveChangePasswordTarget(ENTRY, { send });
        deliverChangePasswordResult({ changePasswordUrl: null });
        expect(await promise).toBe(ENTRY);
        expect(sent.length).toBe(1);
    });

    it("opens the entry URL when the background does not answer in time", async () => {
        const promise = resolveChangePasswordTarget(ENTRY, { send, timeoutMs: 1000 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(await promise).toBe(ENTRY);
    });

    it("ignores a result that is not http(s)", async () => {
        const promise = resolveChangePasswordTarget(ENTRY, { send });
        deliverChangePasswordResult({ changePasswordUrl: "javascript:alert(1)" });
        expect(await promise).toBe(ENTRY);
    });
});

describe("requestChangePasswordAnswer", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("gives an older pending request up when a new one starts", async () => {
        const send = () => undefined;
        const first = requestChangePasswordAnswer("https://a.example/", send, 60000);
        const second = requestChangePasswordAnswer("https://b.example/", send, 60000);
        expect(await first).toBeUndefined();
        deliverChangePasswordResult({ changePasswordUrl: "https://b.example/pw" });
        expect(await second).toEqual({ changePasswordUrl: "https://b.example/pw" });
    });

    it("returns false when nothing is waiting", () => {
        expect(deliverChangePasswordResult({ changePasswordUrl: null })).toBe(false);
    });
});
