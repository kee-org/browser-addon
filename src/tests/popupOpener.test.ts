import { describe, expect, it, vi } from "vitest";
import { openPopupWithRetry } from "../background/popupOpener";

function deps(results: ("ok" | "reject" | "throw")[]) {
    const calls: string[] = [];
    const openPopup = vi.fn(() => {
        const r = results.shift();
        calls.push("open");
        if (r === "throw") throw new Error("sync failure");
        return r === "ok" ? Promise.resolve() : Promise.reject(new Error("Popup is disabled"));
    });
    const dismissPageOverlays = vi.fn(() => calls.push("dismiss"));
    const fallback = vi.fn((_reason: unknown) => calls.push("fallback"));
    return { calls, openPopup, dismissPageOverlays, fallback, delayMs: 0 };
}

describe("openPopupWithRetry", () => {
    it("opens at once without dismissing anything", async () => {
        const d = deps(["ok"]);
        await expect(openPopupWithRetry(d)).resolves.toBe(true);
        expect(d.calls).toEqual(["open"]);
    });

    it("makes the first attempt in the same turn as the call", () => {
        const d = deps(["ok"]);
        void openPopupWithRetry(d);
        expect(d.openPopup).toHaveBeenCalledTimes(1);
    });

    it("dismisses page overlays and retries once after a rejection", async () => {
        const d = deps(["reject", "ok"]);
        await expect(openPopupWithRetry(d)).resolves.toBe(true);
        expect(d.calls).toEqual(["open", "dismiss", "open"]);
        expect(d.fallback).not.toHaveBeenCalled();
    });

    it("retries after a synchronous throw too", async () => {
        const d = deps(["throw", "ok"]);
        await expect(openPopupWithRetry(d)).resolves.toBe(true);
        expect(d.calls).toEqual(["open", "dismiss", "open"]);
    });

    it("falls back once when the retry fails as well", async () => {
        const d = deps(["reject", "reject"]);
        await expect(openPopupWithRetry(d)).resolves.toBe(false);
        expect(d.calls).toEqual(["open", "dismiss", "open", "fallback"]);
        expect(d.fallback).toHaveBeenCalledTimes(1);
    });

    it("still retries when dismissing throws", async () => {
        const d = deps(["reject", "ok"]);
        d.dismissPageOverlays.mockImplementation(() => {
            throw new Error("dead port");
        });
        await expect(openPopupWithRetry(d)).resolves.toBe(true);
        expect(d.openPopup).toHaveBeenCalledTimes(2);
    });

    it("falls back without retrying when the browser has no openPopup", async () => {
        const d = deps([]);
        await expect(openPopupWithRetry({ ...d, openPopup: undefined })).resolves.toBe(false);
        expect(d.calls).toEqual(["fallback"]);
    });

    it("logs a failed first attempt as a warning with its reason, and the rest as debug", async () => {
        const log = vi.fn();
        await openPopupWithRetry({ ...deps(["reject", "ok"]), log });
        expect(log.mock.calls.map(c => c[1])).toEqual(["debug", "warn", "debug", "debug"]);
        expect(log.mock.calls[1][0]).toContain("Popup is disabled");
    });

    it("logs no warning when the first attempt works", async () => {
        const log = vi.fn();
        await openPopupWithRetry({ ...deps(["ok"]), log });
        expect(log.mock.calls.map(c => c[1])).toEqual(["debug", "debug"]);
    });

    it("waits before retrying", async () => {
        vi.useFakeTimers();
        try {
            const d = deps(["reject", "ok"]);
            const result = openPopupWithRetry({ ...d, delayMs: 300 });
            await vi.advanceTimersByTimeAsync(299);
            expect(d.openPopup).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            await expect(result).resolves.toBe(true);
            expect(d.openPopup).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});
