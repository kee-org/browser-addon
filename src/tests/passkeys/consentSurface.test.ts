// The consent page in the toolbar popup, with the window as the fallback (PASSKEYS_V2 4.1). Covers the
// surface choice, the toolbar popup override and its restore at every end, the sender rule for each surface,
// and what happens when the page goes away. Real message paths through PasskeyManager, with fake browser APIs.

import { describe, expect, it } from "vitest";
import {
    bridgeSender,
    buildHarness,
    bytesOf,
    createOpts,
    DEFAULT_POPUP,
    DIALOG_URL,
    dialogSender,
    fakePort,
    goodHints,
    popupSender,
    settle,
    type FakePort
} from "./harness/backgroundHarness";
import { PASSKEY_REQUESTS_KEY } from "../../background/passkeys/PasskeyManager";
import { isConsentSurfaceSender, type ConsentSurfaceExpectation } from "../../background/passkeys/dialogPort";

const PAGE = "chrome-extension://keeextensionid/dist/dialogs/passkeyConsent.html";
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
const POPUP_PATH = /^dist\/dialogs\/passkeyConsent\.html#t=[A-Za-z0-9_-]{22}$/;

type Harness = ReturnType<typeof buildHarness>;

const decisions = (port: FakePort) => port.posted.filter(m => m.kind === "decision");
const setPopups = (h: Harness) => h.popupCalls.filter(c => c.method === "setPopup").map(c => c.arg);
const lastSetPopup = (h: Harness) => setPopups(h).at(-1);
// The stored record of the one request in progress (the record map is keyed by request id).
const storedRecord = (h: Harness) => Object.values((h.storageData[PASSKEY_REQUESTS_KEY] as Record<string, any>) ?? {})[0];

async function beginCreate(h: Harness, bridge: FakePort, tabBridge = bridge, callId = 1) {
    tabBridge.emit({ kind: "begin", callId, op: "create", opts: createOpts(), hints: goodHints() });
    await settle();
    tabBridge.emit({ kind: "claimed", callId });
    await settle();
}

// The popup-first path: the request is claimed, the popup is opened, and the page says hello with its token.
async function openPopupConsent(h: Harness, bridge: FakePort) {
    await beginCreate(h, bridge);
    const popup = setPopups(h).find(p => POPUP_PATH.test(p.popup));
    const token = String(popup?.popup).split("#t=")[1];
    const page = fakePort(popupSender(`${DIALOG_URL}#t=${token}`));
    h.manager.onDialogPort(page);
    page.emit({ kind: "hello", token });
    await settle();
    return { page, token };
}

describe("PASSKEYS_V2 4.1: the consent page is shown in the toolbar popup first", () => {
    it("overrides the popup of the request's tab with the consent page and opens it in that tab's window", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        expect(h.popupCalls.map(c => c.method)).toEqual(["setPopup", "openPopup"]);
        expect(setPopups(h)[0]).toEqual({ tabId: 7, popup: expect.stringMatching(POPUP_PATH) });
        expect(h.popupCalls[1].arg).toEqual({ windowId: 3 });
        expect(h.windowsCreated).toHaveLength(0);
        expect(bridge.posted.filter(m => m.kind === "decision")).toHaveLength(0);
    });

    it("SI-23: the override is recorded (tab id only) before the browser is asked to open the popup", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        const open = h.popupCalls.find(c => c.method === "openPopup");
        expect(open?.recordAtCall).toBeDefined();
        const recorded = Object.values(open?.recordAtCall as Record<string, any>)[0];
        expect(recorded).toMatchObject({ tabId: 7, overrideTabId: 7 });
        expect(Object.keys(recorded).some(k => /token|hash|challenge|clientData/i.test(k))).toBe(false);
    });

    it("the page's hello is accepted from the popup, and the tab's override is put back at once", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        expect(page.posted.map(m => m.kind)).toContain("context");
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
        expect(storedRecord(h).overrideTabId).toBeNull();
    });

    it("a popup the browser refuses (openPopup rejects): the override is put back and the fallback window opens", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        expect(h.popupCalls.map(c => c.method)).toEqual(["setPopup", "openPopup", "setPopup"]);
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
        expect(h.windowsCreated).toHaveLength(1);
        expect(storedRecord(h).overrideTabId).toBeNull();
        // The window's own page is accepted as before.
        const win = h.windowsCreated[0];
        const page = fakePort(dialogSender(win.id, win.url));
        h.manager.onDialogPort(page);
        page.emit({ kind: "hello", token: win.url.split("#t=")[1] });
        await settle();
        expect(page.posted.map(m => m.kind)).toContain("context");
    });

    it("a refused setPopup opens the fallback window without asking the browser for a popup", async () => {
        const h = buildHarness({ popup: "setThrows" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        expect(h.popupCalls.some(c => c.method === "openPopup")).toBe(false);
        expect(h.windowsCreated).toHaveLength(1);
        expect(storedRecord(h).overrideTabId).toBeNull();
    });

    it("when neither the popup nor a window can be shown, the call falls through to the browser", async () => {
        const h = buildHarness({
            windows: {
                create: async () => {
                    throw new Error("no window");
                },
                remove: async () => undefined,
                update: async () => undefined
            }
        } as any);
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
    });

    it("while a consent page is open for one request, a second request in another tab falls through", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        const other = fakePort(bridgeSender(8, 4));
        h.manager.onBridgePort(bridge);
        h.manager.onBridgePort(other);
        await openPopupConsent(h, bridge);
        await beginCreate(h, other, other);
        expect(decisions(other).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });
});

describe("the tab's popup override is put back at every end of the request", () => {
    it("Cancel: the default popup is restored, the page is told the request is closed", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        page.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(decisions(bridge).at(-1)).toMatchObject({ d: "reject", code: "NotAllowedError" });
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
        expect(page.posted.at(-1)).toEqual({ kind: "state", phase: "closed" });
        expect(h.storageData[PASSKEY_REQUESTS_KEY]).toEqual({});
    });

    it("Use the browser: the default popup is restored and the call falls through once focus is back", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        page.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
        expect(page.posted.at(-1)).toEqual({ kind: "state", phase: "closed" });
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });

    it("the originating page goes away (bridge disconnects): the default popup is restored", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await openPopupConsent(h, bridge);
        bridge.disconnect();
        await settle();
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
        expect(h.storageData[PASSKEY_REQUESTS_KEY]).toEqual({});
    });

    it("the page never says hello: the render deadline ends the request and the default popup is restored", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        await beginCreate(h, bridge);
        expect(lastSetPopup(h)).toMatchObject({ tabId: 7, popup: expect.stringMatching(POPUP_PATH) });
        h.fire(3000);
        await settle();
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
    });

    it("a worker that stopped while the override was in place restores the default popup at start (SI-23)", async () => {
        const h = buildHarness();
        h.storageData[PASSKEY_REQUESTS_KEY] = {
            "req-1": {
                requestId: "req-1",
                op: "create",
                rpId: "login.example.com",
                state: "awaitingUser",
                tabId: 7,
                dialogWindowId: null,
                overrideTabId: 7,
                createdAt: 1,
                expiresAt: 2
            },
            "req-2": {
                requestId: "req-2",
                op: "get",
                rpId: "other.example.com",
                state: "awaitingUser",
                tabId: 8,
                dialogWindowId: null,
                overrideTabId: null,
                createdAt: 1,
                expiresAt: 2
            }
        };
        await h.manager.restoreAfterRestart();
        expect(h.popupCalls).toEqual([{ method: "setPopup", arg: { tabId: 7, popup: DEFAULT_POPUP } }]);
        expect(h.storageData[PASSKEY_REQUESTS_KEY]).toEqual({});
    });
});

describe("the page after its request has ended", () => {
    it("a page whose token belongs to no request is told the request is closed, so it does not wait", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        page.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        // The same token again, from a page that opened after the request ended.
        const late = fakePort(popupSender(`${DIALOG_URL}#t=${TOKEN}`));
        h.manager.onDialogPort(late);
        late.emit({ kind: "hello", token: TOKEN });
        await settle();
        expect(late.posted).toEqual([{ kind: "state", phase: "closed" }]);
    });

    it("a token of a live request that another page already holds gets nothing (SI-7)", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { token } = await openPopupConsent(h, bridge);
        const again = fakePort(popupSender(`${DIALOG_URL}#t=${token}`));
        h.manager.onDialogPort(again);
        again.emit({ kind: "hello", token });
        await settle();
        expect(again.posted).toHaveLength(0);
    });
});

describe("the popup closing (the user clicked elsewhere) is a cancel before the decision", () => {
    it("the popup's port disconnecting while the user has not decided: NotAllowedError, and the override is restored", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        page.disconnect();
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
        expect(lastSetPopup(h)).toEqual({ tabId: 7, popup: DEFAULT_POPUP });
    });

    it("the popup closing after the user approved does not change the outcome: the result is still delivered", async () => {
        const h = buildHarness({ popup: "ok" });
        const bridge = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(bridge);
        const { page } = await openPopupConsent(h, bridge);
        page.emit({ kind: "rendered" });
        page.emit({ kind: "armed" });
        h.advance(800);
        page.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        page.disconnect();
        await settle();
        expect(decisions(bridge).filter(m => m.d === "reject")).toHaveLength(0);
        expect(bridge.posted).toContainEqual(expect.objectContaining({ kind: "result", callId: 1, d: "created" }));
    });
});

describe("sender rule for each consent surface (isConsentSurfaceSender)", () => {
    const popupRequest: ConsentSurfaceExpectation = { runtimeId: "keeextensionid", pageUrl: PAGE, surface: { kind: "popup" } };
    const windowRequest: ConsentSurfaceExpectation = { ...popupRequest, surface: { kind: "window", windowId: 42 } };

    it("a popup request accepts the action popup: no tab, frame 0 or no frame id, any fragment", () => {
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc` }, popupRequest)).toBe(true);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, frameId: 0 }, popupRequest)).toBe(true);
    });

    it("a popup request refuses a tab sender (the consent page in a tab or a window), even in Kee's own window", () => {
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, frameId: 0, tab: { windowId: 42 } }, popupRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, tab: { windowId: 3 } }, popupRequest)).toBe(false);
    });

    it("a popup request refuses a subframe, another extension, another page and another path", () => {
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, frameId: 1 }, popupRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "other", url: `${PAGE}#t=abc` }, popupRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: "chrome-extension://keeextensionid/dist/popup/index.html#t=abc" }, popupRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}/../x` }, popupRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: undefined }, popupRequest)).toBe(false);
    });

    it("a window request refuses the popup sender (no tab), and accepts only its own window's top frame", () => {
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc` }, windowRequest)).toBe(false);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, frameId: 0, tab: { windowId: 42 } }, windowRequest)).toBe(true);
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc`, frameId: 0, tab: { windowId: 43 } }, windowRequest)).toBe(false);
    });

    it("a request with no consent surface yet accepts nothing", () => {
        const none: ConsentSurfaceExpectation = { ...popupRequest, surface: null };
        expect(isConsentSurfaceSender({ id: "keeextensionid", url: `${PAGE}#t=abc` }, none)).toBe(false);
    });
});
