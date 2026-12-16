import { describe, expect, it, vi } from "vitest";
import {
    allowedWhileOpening,
    computeFloatingPopupPosition,
    floatingTokenFromUrl,
    FloatingPopupManager,
    FLOATING_POPUP_OPENING_GUARD_MS,
    FLOATING_POPUP_TOKEN_TTL_MS,
    FLOATING_POPUP_HEIGHT,
    FLOATING_POPUP_MATCHES_WIDTH,
    FLOATING_POPUP_WIDTH,
    sanitiseAnchor,
    shouldOpenFloatingPopupFirst,
    windowHasToolbar
} from "../background/floatingPopup";

describe("shouldOpenFloatingPopupFirst", () => {
    const base = { alwaysOpenFloatingPopup: false, targetWindowType: "normal", openPopupSupported: true };
    it("uses the toolbar popup for a normal window", () => {
        expect(shouldOpenFloatingPopupFirst(base)).toBe(false);
    });
    it("uses the floating popup when the setting is on", () => {
        expect(shouldOpenFloatingPopupFirst({ ...base, alwaysOpenFloatingPopup: true })).toBe(true);
    });
    it("uses the floating popup for windows that are not normal", () => {
        expect(shouldOpenFloatingPopupFirst({ ...base, targetWindowType: "popup" })).toBe(true);
        expect(shouldOpenFloatingPopupFirst({ ...base, targetWindowType: "app" })).toBe(true);
    });
    it("uses the floating popup when openPopup does not exist", () => {
        expect(shouldOpenFloatingPopupFirst({ ...base, openPopupSupported: false })).toBe(true);
    });
    it("does not treat an unknown window type as a reason", () => {
        expect(shouldOpenFloatingPopupFirst({ ...base, targetWindowType: undefined })).toBe(false);
        expect(windowHasToolbar(undefined)).toBe(true);
        expect(windowHasToolbar("popup")).toBe(false);
        expect(windowHasToolbar("normal")).toBe(true);
    });
});

describe("sanitiseAnchor", () => {
    it("accepts finite coordinates", () => {
        expect(sanitiseAnchor({ screenX: 10, screenY: -5 })).toEqual({ screenX: 10, screenY: -5 });
    });
    it("rejects everything else", () => {
        expect(sanitiseAnchor(undefined)).toBeUndefined();
        expect(sanitiseAnchor("x")).toBeUndefined();
        expect(sanitiseAnchor({ screenX: NaN, screenY: 1 })).toBeUndefined();
        expect(sanitiseAnchor({ screenX: 1, screenY: Infinity })).toBeUndefined();
        expect(sanitiseAnchor({ screenX: "1", screenY: 1 })).toBeUndefined();
        expect(sanitiseAnchor({ screenX: 1e9, screenY: 1 })).toBeUndefined();
    });
    it("keeps a valid screen area and drops an invalid one", () => {
        const screen = { left: -1920, top: 0, width: 1920, height: 1080 };
        expect(sanitiseAnchor({ screenX: 1, screenY: 2, screen })).toEqual({ screenX: 1, screenY: 2, screen });
        expect(sanitiseAnchor({ screenX: 1, screenY: 2, screen: { left: 0, top: 0, width: 0, height: 10 } })).toEqual({ screenX: 1, screenY: 2 });
        expect(sanitiseAnchor({ screenX: 1, screenY: 2, screen: { left: "0", top: 0, width: 10, height: 10 } })).toEqual({ screenX: 1, screenY: 2 });
    });
});

describe("computeFloatingPopupPosition", () => {
    const bounds = { left: 100, top: 50, width: 1600, height: 1000 };
    const size = { width: 400, height: 600 };

    it("puts the popup below the click with its right edge at the click", () => {
        expect(computeFloatingPopupPosition({ screenX: 900, screenY: 300 }, bounds, size)).toEqual({ left: 500, top: 316 });
    });
    it("keeps the popup inside the target window", () => {
        expect(computeFloatingPopupPosition({ screenX: 150, screenY: 300 }, bounds, size)).toEqual({ left: 100, top: 316 });
        expect(computeFloatingPopupPosition({ screenX: 5000, screenY: 2000 }, bounds, size)).toEqual({ left: 1300, top: 450 });
    });
    it("goes above the click when there is no room below", () => {
        expect(computeFloatingPopupPosition({ screenX: 5000, screenY: 1000 }, bounds, size)).toEqual({ left: 1300, top: 384 });
    });
    it("stays on the click's screen rather than inside a small sign-in window", () => {
        const signIn = { left: 700, top: 200, width: 500, height: 400 };
        const screen = { left: 0, top: 0, width: 1920, height: 1040 };
        // Below the click, outside the sign-in window
        expect(computeFloatingPopupPosition({ screenX: 1150, screenY: 300, screen }, signIn, size)).toEqual({ left: 750, top: 316 });
        // Near the screen's bottom: above the click
        expect(computeFloatingPopupPosition({ screenX: 1150, screenY: 900, screen }, signIn, size)).toEqual({ left: 750, top: 284 });
        // Near the screen's left edge: kept on the screen
        expect(computeFloatingPopupPosition({ screenX: 100, screenY: 300, screen }, signIn, size)).toEqual({ left: 0, top: 316 });
    });
    it("aligns to the left and top of a window smaller than the popup", () => {
        const small = { left: 10, top: 20, width: 300, height: 300 };
        expect(computeFloatingPopupPosition({ screenX: 200, screenY: 100 }, small, size)).toEqual({ left: 10, top: 20 });
    });
    it("goes to the top right of the window without an anchor", () => {
        const p = computeFloatingPopupPosition(undefined, bounds, size);
        expect(p.left + size.width).toBeLessThanOrEqual(1700);
        expect(p.left).toBeGreaterThan(1200);
        expect(p.top).toBeGreaterThanOrEqual(50);
    });
    it("ignores absurd anchors", () => {
        const withBad = computeFloatingPopupPosition({ screenX: NaN, screenY: 1 }, bounds, size);
        expect(withBad).toEqual(computeFloatingPopupPosition(undefined, bounds, size));
    });
    it("uses the anchor alone when the bounds are unknown, and nothing when both are", () => {
        expect(computeFloatingPopupPosition({ screenX: 900, screenY: 300 }, undefined, size)).toEqual({ left: 500, top: 316 });
        expect(computeFloatingPopupPosition(undefined, undefined, size)).toBeUndefined();
        expect(computeFloatingPopupPosition(undefined, { left: undefined, top: 0, width: 5, height: 5 }, size)).toBeUndefined();
    });
    it("rounds to integers", () => {
        const p = computeFloatingPopupPosition({ screenX: 900.6, screenY: 300.4 }, bounds, size);
        expect(Number.isInteger(p.left) && Number.isInteger(p.top)).toBe(true);
    });
    it("defaults to the real popup size", () => {
        const p = computeFloatingPopupPosition({ screenX: 1000, screenY: 100 }, bounds);
        expect(p.left).toBe(1000 - FLOATING_POPUP_WIDTH);
        expect(FLOATING_POPUP_HEIGHT).toBeGreaterThan(570);
    });
});

function setup(createResult: any = { id: 7, tabs: [{ id: 70 }] }) {
    const windows = {
        create: vi.fn().mockResolvedValue(createResult),
        get: vi.fn().mockResolvedValue({ left: 0, top: 0, width: 1920, height: 1080 }),
        remove: vi.fn().mockResolvedValue(undefined),
        update: vi.fn().mockResolvedValue(undefined)
    };
    const tabs = { update: vi.fn().mockResolvedValue(undefined) };
    const manager = new FloatingPopupManager({ windows, tabs, popupUrl: "chrome-extension://x/dist/popup/index.html", windowIdNone: -1 });
    return { windows, tabs, manager };
}

describe("FloatingPopupManager", () => {
    it("uses the width it is given for the window and its position", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 }, { screenX: 1000, screenY: 200 }, FLOATING_POPUP_MATCHES_WIDTH);
        expect(FLOATING_POPUP_MATCHES_WIDTH).toBe(FLOATING_POPUP_WIDTH + 40);
        expect(windows.create).toHaveBeenCalledWith(
            expect.objectContaining({ width: FLOATING_POPUP_MATCHES_WIDTH, height: FLOATING_POPUP_HEIGHT, left: 1000 - FLOATING_POPUP_MATCHES_WIDTH })
        );
    });

    it("creates a focused popup window and records the state", async () => {
        const { windows, manager } = setup();
        expect(await manager.open({ tabId: 5, windowId: 2 }, { screenX: 1000, screenY: 200 })).toBe(true);
        expect(windows.create).toHaveBeenCalledWith(
            expect.objectContaining({ type: "popup", focused: true, url: expect.stringMatching(/^chrome-extension:\/\/x\/dist\/popup\/index\.html\?floating=[0-9a-f-]{36}$/), left: 1000 - FLOATING_POPUP_WIDTH, top: 216 })
        );
        expect(manager.state).toMatchObject({ windowId: 7, pickerTabId: 70, targetTabId: 5, targetWindowId: 2 });
        expect(manager.isFloatingPopupWindow(7)).toBe(true);
        expect(manager.isFloatingPopupWindow(8)).toBe(false);
        expect(manager.isFloatingPopupTab(70)).toBe(true);
        expect(manager.isFloatingPopupTab(5)).toBe(false);
        expect(manager.targetTabId).toBe(5);
    });

    it("returns false when the window cannot be created", async () => {
        const a = setup(null);
        expect(await a.manager.open({ tabId: 5, windowId: 2 })).toBe(false);
        expect(a.manager.state).toBeNull();
        const b = setup();
        b.windows.create.mockRejectedValue(new Error("no"));
        expect(await b.manager.open({ tabId: 5, windowId: 2 })).toBe(false);
    });

    it("still opens when the target window cannot be read", async () => {
        const { windows, manager } = setup();
        windows.get.mockRejectedValue(new Error("gone"));
        expect(await manager.open({ tabId: 5, windowId: 2 })).toBe(true);
        expect(windows.create.mock.calls[0][0].left).toBeUndefined();
    });

    it("closes the existing popup before opening another, without refocusing", async () => {
        const { windows, tabs, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        windows.create.mockResolvedValue({ id: 8, tabs: [{ id: 80 }] });
        await manager.open({ tabId: 6, windowId: 3 });
        expect(windows.remove).toHaveBeenCalledWith(7);
        expect(windows.update).not.toHaveBeenCalled();
        expect(tabs.update).not.toHaveBeenCalled();
        expect(manager.state).toMatchObject({ windowId: 8, targetTabId: 6 });
    });

    it("clears the state and refocuses the target when the popup window is removed", async () => {
        const { windows, tabs, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        await manager.onWindowRemoved(99);
        expect(manager.state).not.toBeNull();
        await manager.onWindowRemoved(7);
        expect(manager.state).toBeNull();
        expect(windows.update).toHaveBeenCalledWith(2, { focused: true });
        expect(tabs.update).toHaveBeenCalledWith(5, { active: true });
    });

    it("survives a failed refocus", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        windows.update.mockRejectedValue(new Error("gone"));
        await expect(manager.onWindowRemoved(7)).resolves.toBeUndefined();
    });

    it("closes the popup when its target tab is closed", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        await manager.onTabRemoved(6);
        expect(windows.remove).not.toHaveBeenCalled();
        await manager.onTabRemoved(5);
        expect(windows.remove).toHaveBeenCalledWith(7);
        expect(manager.state).toBeNull();
    });

    it("closes on focus moving to another window, but only after the popup had focus", async () => {
        const { windows, manager } = setup({ id: 7, focused: false, tabs: [{ id: 70 }] });
        await manager.open({ tabId: 5, windowId: 2 });
        await manager.onFocusChanged(2);
        expect(windows.remove).not.toHaveBeenCalled();
        await manager.onFocusChanged(7);
        await manager.onFocusChanged(-1);
        expect(windows.remove).not.toHaveBeenCalled();
        await manager.onFocusChanged(7);
        await manager.onFocusChanged(2);
        expect(windows.remove).toHaveBeenCalledWith(7);
        expect(windows.update).not.toHaveBeenCalled();
        expect(manager.state).toBeNull();
    });

    it("counts a window created focused as having had focus, since its focus event can come first", async () => {
        const { windows, manager } = setup({ id: 7, focused: true, tabs: [{ id: 70 }] });
        await manager.open({ tabId: 5, windowId: 2 });
        await manager.onFocusChanged(2);
        expect(windows.remove).toHaveBeenCalledWith(7);
    });

    it("does nothing for events when there is no popup", async () => {
        const { windows, manager } = setup();
        await manager.onFocusChanged(2);
        await manager.onTabRemoved(5);
        await manager.onWindowRemoved(7);
        expect(windows.remove).not.toHaveBeenCalled();
        expect(manager.isFloatingPopupWindow(7)).toBe(false);
        expect(manager.targetTabId).toBeUndefined();
    });
});

const POPUP = "chrome-extension://x/dist/popup/index.html";

function tokenOf(windows: { create: { mock: { calls: any[][] } } }, call = 0): string {
    return new URL(windows.create.mock.calls[call][0].url).searchParams.get("floating");
}

describe("floating popup launch tokens", () => {
    it("is recorded before windows.create is called, so a page that connects early can claim it", async () => {
        const { windows, manager } = setup();
        let claimedDuringCreate: any = "not run";
        windows.create.mockImplementation(async (info: any) => {
            claimedDuringCreate = manager.claimFromSenderUrl(info.url);
            return { id: 7, tabs: [{ id: 70 }] };
        });
        await manager.open({ tabId: 5, windowId: 2 });
        expect(claimedDuringCreate).toEqual({ tabId: 5, windowId: 2 });
    });

    it("works once only", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        const url = windows.create.mock.calls[0][0].url;
        expect(manager.claimFromSenderUrl(url)).toEqual({ tabId: 5, windowId: 2 });
        expect(manager.claimFromSenderUrl(url)).toBeNull();
    });

    it("is unguessable and different for each popup", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        await manager.open({ tabId: 5, windowId: 2 });
        expect(tokenOf(windows, 0)).not.toEqual(tokenOf(windows, 1));
        expect(tokenOf(windows, 0)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("refuses unknown tokens, a missing token, other pages and the toolbar popup", async () => {
        const { manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        expect(manager.claimFromSenderUrl(POPUP + "?floating=nope")).toBeNull();
        expect(manager.claimFromSenderUrl(POPUP)).toBeNull();
        expect(manager.claimFromSenderUrl(undefined)).toBeNull();
        expect(floatingTokenFromUrl("https://evil.example/dist/popup/index.html?floating=a", POPUP)).toBeNull();
        expect(floatingTokenFromUrl(POPUP + "?floating=a", POPUP)).toBe("a");
    });

    it("is refused once it has expired", async () => {
        let t = 1000;
        const windows = { create: vi.fn().mockResolvedValue({ id: 7, tabs: [{ id: 70 }] }), get: vi.fn().mockResolvedValue({}), remove: vi.fn().mockResolvedValue(undefined), update: vi.fn() };
        const manager = new FloatingPopupManager({ windows: windows as any, tabs: { update: vi.fn() }, popupUrl: POPUP, now: () => t });
        await manager.open({ tabId: 5, windowId: 2 });
        t += FLOATING_POPUP_TOKEN_TTL_MS;
        expect(manager.claimFromSenderUrl(windows.create.mock.calls[0][0].url)).toBeNull();
    });

    it("is discarded when the popup is replaced or closed, or the window cannot be created", async () => {
        const { windows, manager } = setup();
        await manager.open({ tabId: 5, windowId: 2 });
        const first = windows.create.mock.calls[0][0].url;
        await manager.open({ tabId: 6, windowId: 3 });
        expect(manager.claimFromSenderUrl(first)).toBeNull();
        expect(manager.pendingTokenCount).toBe(1);
        await manager.close();
        expect(manager.pendingTokenCount).toBe(0);
        windows.create.mockRejectedValue(new Error("no"));
        await manager.open({ tabId: 5, windowId: 2 });
        expect(manager.pendingTokenCount).toBe(0);
    });
});

describe("floating popup opening guard", () => {
    it("ignores events for other windows only while the popup is being opened", async () => {
        const { windows, manager } = setup();
        let during: boolean[] = [];
        windows.create.mockImplementation(async () => {
            during = [manager.shouldIgnoreWhileOpening(99), manager.shouldIgnoreWhileOpening(2)];
            return { id: 7, tabs: [{ id: 70 }] };
        });
        expect(manager.shouldIgnoreWhileOpening(99)).toBe(false);
        await manager.open({ tabId: 5, windowId: 2 });
        expect(during).toEqual([true, false]);
        expect(manager.isOpening).toBe(false);
        expect(manager.shouldIgnoreWhileOpening(99)).toBe(false);
    });

    it("ends when windows.create rejects or returns nothing", async () => {
        const { windows, manager } = setup();
        windows.create.mockRejectedValue(new Error("no"));
        await manager.open({ tabId: 5, windowId: 2 });
        expect(manager.isOpening).toBe(false);
        windows.create.mockResolvedValue(undefined);
        await manager.open({ tabId: 5, windowId: 2 });
        expect(manager.isOpening).toBe(false);
    });

    it("ends after a timeout even if windows.create never resolves", async () => {
        vi.useFakeTimers();
        try {
            const { windows, manager } = setup();
            windows.create.mockReturnValue(new Promise(() => undefined));
            void manager.open({ tabId: 5, windowId: 2 });
            await vi.advanceTimersByTimeAsync(10);
            expect(manager.isOpening).toBe(true);
            expect(manager.shouldIgnoreWhileOpening(99)).toBe(true);
            await vi.advanceTimersByTimeAsync(FLOATING_POPUP_OPENING_GUARD_MS);
            expect(manager.isOpening).toBe(false);
            expect(manager.shouldIgnoreWhileOpening(99)).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("allowedWhileOpening allows everything without a guard", () => {
        expect(allowedWhileOpening(null, 5)).toBe(true);
        expect(allowedWhileOpening({ targetWindowId: 2 }, 2)).toBe(true);
        expect(allowedWhileOpening({ targetWindowId: 2 }, 5)).toBe(false);
        expect(allowedWhileOpening({ targetWindowId: 2 }, undefined)).toBe(false);
    });
});
