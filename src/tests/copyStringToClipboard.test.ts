// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

// Chromium has no usable clipboard in a service worker or a closing popup, so it goes through an
// offscreen document, and only reports success once that document confirms the copy. Firefox has no
// offscreen API and must use the standard clipboard API.

describe("copyStringToClipboard", () => {
    let copyStringToClipboard: (value: string) => Promise<boolean>;

    beforeEach(async () => {
        vi.resetModules();
        delete (globalThis as any).chrome.offscreen;
        delete (globalThis as any).chrome.runtime.getContexts;
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: vi.fn().mockResolvedValue(undefined) }
        });
        ({ copyStringToClipboard } = await import("../common/copyStringToClipboard"));
    });

    function installOffscreen(reply: unknown, existingDocuments = 0) {
        const createDocument = vi.fn().mockResolvedValue(undefined);
        (globalThis as any).chrome.offscreen = { createDocument, Reason: { CLIPBOARD: "CLIPBOARD" } };
        (globalThis as any).chrome.runtime.ContextType = { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" };
        (globalThis as any).chrome.runtime.getContexts = vi
            .fn()
            .mockResolvedValue(new Array(existingDocuments).fill({}));
        (globalThis as any).chrome.runtime.getURL = vi.fn((p: string) => "chrome-extension://id/" + p);
        const sendMessage = vi.fn().mockResolvedValue(reply);
        (globalThis as any).chrome.runtime.sendMessage = sendMessage;
        return { createDocument, sendMessage };
    }

    it("uses the standard clipboard API where there is no offscreen API (Firefox)", async () => {
        expect(await copyStringToClipboard("secret")).toBe(true);
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith("secret");
    });

    it("reports failure when every method fails", async () => {
        (navigator.clipboard.writeText as any).mockRejectedValue(new Error("denied"));
        document.execCommand = vi.fn().mockReturnValue(false);
        expect(await copyStringToClipboard("secret")).toBe(false);
    });

    it("creates the offscreen document, sends it the text and waits for its confirmation", async () => {
        const { createDocument, sendMessage } = installOffscreen({ success: true });
        expect(await copyStringToClipboard("secret")).toBe(true);
        expect(createDocument).toHaveBeenCalledTimes(1);
        expect(sendMessage).toHaveBeenCalledWith({
            type: "copy-data-to-clipboard",
            target: "offscreen-doc",
            data: "secret"
        });
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    });

    it("reuses an offscreen document that is already open instead of failing to create a second", async () => {
        const { createDocument, sendMessage } = installOffscreen({ success: true }, 1);
        expect(await copyStringToClipboard("secret")).toBe(true);
        expect(createDocument).not.toHaveBeenCalled();
        expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("falls back to the standard API when the offscreen document does not confirm the copy", async () => {
        installOffscreen({ success: false });
        expect(await copyStringToClipboard("secret")).toBe(true);
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith("secret");
    });
});
