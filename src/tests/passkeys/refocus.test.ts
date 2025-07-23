import { describe, expect, it } from "vitest";
import { buildHarness, bridgeSender, createOpts, dialogSender, fakePort, goodHints, settle, type FakePort } from "./harness/backgroundHarness";

// Opens a consent window for a create call and returns the parts the refocus tests need.
async function consentWindowOpen() {
    const h = buildHarness();
    const bridge: FakePort = fakePort(bridgeSender(7, 3));
    h.manager.onBridgePort(bridge);
    bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
    await settle();
    bridge.emit({ kind: "claimed", callId: 1 });
    await settle();
    const win = h.windowsCreated[0];
    const dialog = fakePort(dialogSender(win.id, win.url));
    h.manager.onDialogPort(dialog);
    dialog.emit({ kind: "hello", token: win.url.split("#t=")[1] });
    await settle();
    return { h, bridge, dialog, win };
}

describe("F-13: 'Use browser or another device' refocuses the page before falling through", () => {
    it("closes the window, focuses the originating tab and window, waits for focus, then falls through", async () => {
        const { h, bridge, dialog, win } = await consentWindowOpen();
        dialog.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        expect(h.windowsRemoved).toContain(win.id);
        expect(h.windowsUpdated).toContainEqual({ id: 3, info: { focused: true } });
        expect(h.tabsUpdated).toContainEqual({ id: 7, info: { active: true } });
        expect(bridge.posted.some(m => m.kind === "queryFocus" && m.callId === 1)).toBe(true);
        expect(bridge.posted.filter(m => m.kind === "decision")).toHaveLength(0);
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });

    it("F-13: when focus is not regained within 1000 ms the call rejects NotAllowedError instead", async () => {
        const { h, bridge, dialog } = await consentWindowOpen();
        dialog.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        h.fire(1000);
        await settle();
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
    });

    it("F-13: a focusState reporting not focused is treated as no focus (reject)", async () => {
        const { h, bridge, dialog } = await consentWindowOpen();
        dialog.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        bridge.emit({ kind: "focusState", callId: 1, focused: false, visible: true });
        await settle();
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
        expect(h.windowsRemoved).toHaveLength(1);
    });

    it("9.2: a consent window that never reports rendered within 3000 ms is closed and falls through via the refocus procedure", async () => {
        const { h, bridge } = await consentWindowOpen();
        h.fire(3000);
        await settle();
        expect(h.windowsRemoved).toHaveLength(1);
        expect(bridge.posted.some(m => m.kind === "queryFocus")).toBe(true);
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });

    it("F-13: a window that cannot be created after claim refocuses and falls through, the user having seen nothing", async () => {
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
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(bridge.posted.some(m => m.kind === "queryFocus")).toBe(true);
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });
});
