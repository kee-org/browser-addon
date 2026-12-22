// Conditional sign-in through the Kee field icon (F3, part B): the Offered state, the offer to the page, the click
// routing and the consent for a conditional request. Driven through PasskeyManager with fakes (harness/backgroundHarness).
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    assertionReply,
    bridgeSender,
    buildHarness,
    bytesOf,
    dialogSender,
    enc,
    fakePort,
    getOpts,
    goodHints,
    PAGE_ORIGIN,
    RP_ID,
    settle,
    type FakePort
} from "./harness/backgroundHarness";
import { advance, CONDITIONAL_CAP_MS, PasskeyState, type PasskeyRequest } from "../../background/passkeys/PasskeyRequest";
import { PASSKEY_REQUESTS_KEY } from "../../background/passkeys/PasskeyManager";

const TAB = 7;
const CRED = bytesOf(32, 42);
const CONDITIONAL = { mediation: "conditional" };

function passkeyInfo(credentialId: Uint8Array = CRED, dbFileName = "/db/a.kdbx") {
    return {
        entryUuid: "22222222222222222222222222222222",
        dbFileName,
        dbName: "A",
        groupPath: "Root",
        title: "Example",
        username: "alice",
        credentialId: enc(credentialId),
        rpId: RP_ID,
        createdAt: null,
        lastUsedAt: null,
        backupEligible: true,
        alg: -7
    };
}

// A FindPasskeys answer with these passkeys. `state` is shared so a test can change what the databases hold.
function findWith(state: { passkeys: unknown[] }) {
    return (method: string, params: any) => {
        if (method === "FindPasskeys") return { result: { passkeys: state.passkeys, databases: [] } };
        if (method === "GetPasskeyAssertion") return { result: assertionReply(params.rpId, CRED, 0x01, 0, params.clientDataJson) };
        return { error: { message: "PASSKEY_INTERNAL" } };
    };
}

function getBegin(bridge: FakePort, callId = 1, opts: Record<string, unknown> = {}, hints = goodHints()) {
    bridge.emit({ kind: "begin", callId, op: "get", opts: getOpts({ ...CONDITIONAL, ...opts }), hints });
}

const decisionsOf = (port: FakePort) => port.posted.filter(m => m.kind === "decision");
const lastDecision = (port: FakePort) => decisionsOf(port).at(-1);
const claims = (port: FakePort) => port.posted.filter(m => m.kind === "claim");
const dialogStates = (port: FakePort) => port.posted.filter(m => m.kind === "state");

// Claims the call from the background (the bridge answers claimed) and opens the consent window, then binds its port.
async function openConsentFromClick(h: ReturnType<typeof buildHarness>, bridge: FakePort, callId = 1) {
    bridge.emit({ kind: "claimed", callId });
    await settle();
    const win = h.windowsCreated[h.windowsCreated.length - 1];
    const dialog = fakePort(dialogSender(win.id, win.url));
    h.manager.onDialogPort(dialog);
    dialog.emit({ kind: "hello", token: win.url.split("#t=")[1] });
    await settle();
    return { dialog, win };
}

// Arms the consent window (the 750 ms rule) so an approval is honoured.
async function arm(h: ReturnType<typeof buildHarness>, dialog: FakePort) {
    dialog.emit({ kind: "rendered" });
    dialog.emit({ kind: "armed" });
    h.advance(800);
}

// A click on the field icon of a tab, as the background's ShowMatchesInPopup handler makes it.
function click(h: ReturnType<typeof buildHarness>, frameId = 0, passwordsAvailable = false) {
    return h.manager.offeredIconClick(TAB, frameId, passwordsAvailable);
}

describe("F3: the Offered state and its transitions", () => {
    it("F3: Preparing to Offered, Offered to AwaitingUser, and AwaitingUser back to Offered are allowed", () => {
        const req = { state: PasskeyState.Preparing };
        expect(advance(req, PasskeyState.Preparing, PasskeyState.Offered)).toBe(true);
        expect(advance(req, PasskeyState.Offered, PasskeyState.AwaitingUser)).toBe(true);
        expect(advance(req, PasskeyState.AwaitingUser, PasskeyState.Offered)).toBe(true);
    });

    it("F3: a failed request may return to Offered; Offered never goes straight to approval or completion", () => {
        const failed = { state: PasskeyState.Failed };
        expect(advance(failed, PasskeyState.Failed, PasskeyState.Offered)).toBe(true);
        const offered = { state: PasskeyState.Offered };
        expect(advance(offered, PasskeyState.Offered, PasskeyState.Approved)).toBe(false);
        expect(advance(offered, PasskeyState.Offered, PasskeyState.Completed)).toBe(false);
        expect(advance(offered, PasskeyState.Offered, PasskeyState.Signing)).toBe(false);
    });

    it("F3: Offered ends only with Aborted or FellThrough; a finished request never returns to Offered", () => {
        expect(advance({ state: PasskeyState.Offered }, PasskeyState.Offered, PasskeyState.Aborted)).toBe(true);
        expect(advance({ state: PasskeyState.Offered }, PasskeyState.Offered, PasskeyState.FellThrough)).toBe(true);
        for (const from of [PasskeyState.Completed, PasskeyState.Aborted, PasskeyState.FellThrough, PasskeyState.Signing]) {
            expect(advance({ state: from }, from, PasskeyState.Offered)).toBe(false);
        }
    });
});

describe("F3: a conditional get waits in Offered", () => {
    it("F3: with no credentials it is still listening: pending goes to the bridge, and nothing is decided or shown", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "pending" });
        expect(decisionsOf(bridge).some(m => m.d === "fallthrough" || m.d === "reject")).toBe(false);
        expect(claims(bridge)).toHaveLength(0);
        expect(h.windowsCreated).toHaveLength(0);
        expect(h.offers).toEqual([]);
        expect(h.manager.offeredIconClick(TAB, 0, false)).toBe(false);
    });

    it("F3: with a credential the top frame of the tab is offered once, and nothing else is sent to the page", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "pending" });
        expect(h.offers).toEqual([{ tabId: TAB, available: true }]);
    });

    it("F3: the app need not be connected for a conditional call; it waits for a database to open", async () => {
        const h = buildHarness({ appReady: () => false });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "pending" });
    });

    it("F3: silent mediation and an unsupported user verification still fall through before anything starts", async () => {
        for (const opts of [{ mediation: "silent" }, { userVerification: "required" }]) {
            const h = buildHarness();
            const bridge = fakePort(bridgeSender(TAB));
            h.manager.onBridgePort(bridge);
            bridge.emit({ kind: "begin", callId: 1, op: "get", opts: getOpts(opts), hints: goodHints() });
            await settle();
            expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        }
    });

    it("F3: a second conditional call in the same tab ends the first with fallthrough, and the second one listens", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge, 1);
        await settle();
        getBegin(bridge, 2);
        await settle();
        expect(decisionsOf(bridge).find(m => m.callId === 1 && m.d === "fallthrough")).toBeDefined();
        expect(decisionsOf(bridge).find(m => m.callId === 2)).toEqual({ kind: "decision", callId: 2, d: "pending" });
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: true });
    });

    it("F3: a modal call in the tab ends a listening conditional request with fallthrough, then the modal call proceeds", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge, 1);
        await settle();
        bridge.emit({ kind: "begin", callId: 2, op: "get", opts: getOpts({ allowIds: [] }), hints: goodHints() });
        await settle();
        expect(decisionsOf(bridge).find(m => m.callId === 1 && m.d === "fallthrough")).toBeDefined();
        expect(claims(bridge).some(m => m.callId === 2)).toBe(true);
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: false });
    });

    it("F3: the 30-minute cap ends the request with fallthrough (never reject) and withdraws the offer", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        h.fire(CONDITIONAL_CAP_MS);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: false });
        expect(h.manager.offeredIconClick(TAB, 0, false)).toBe(false);
    });

    it("F3: the bridge going away ends the request silently and withdraws the offer", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        bridge.disconnect();
        await settle();
        expect(decisionsOf(bridge).some(m => m.d === "reject")).toBe(false);
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: false });
    });
});

describe("F3: re-finding credentials when the databases change", () => {
    it("F3: a database that opens makes the offer appear, and one that closes withdraws it", async () => {
        const state = { passkeys: [] as unknown[] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(h.offers).toEqual([]);
        state.passkeys = [passkeyInfo()];
        h.manager.refreshOffers();
        await settle();
        expect(h.offers).toEqual([{ tabId: TAB, available: true }]);
        state.passkeys = [];
        h.manager.refreshOffers();
        await settle();
        expect(h.offers).toEqual([
            { tabId: TAB, available: true },
            { tabId: TAB, available: false }
        ]);
    });

    it("F3: a request that is not listening is not searched again", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(click(h)).toBe(true);
        await settle();
        await openConsentFromClick(h, bridge);
        const before = h.rpcCalls.filter(c => c.method === "FindPasskeys").length;
        h.manager.refreshOffers();
        await settle();
        expect(h.rpcCalls.filter(c => c.method === "FindPasskeys").length).toBe(before);
    });
});

describe("F3: the offer to the page carries one boolean, and only on a change", () => {
    it("F3: availability is sent on each change between none and some, and withdrawn when the request ends", async () => {
        const state = { passkeys: [] as unknown[] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        state.passkeys = [passkeyInfo()];
        h.manager.refreshOffers();
        await settle();
        h.manager.refreshOffers(); // still some: nothing new is sent
        await settle();
        state.passkeys = [];
        h.manager.refreshOffers();
        await settle();
        state.passkeys = [passkeyInfo()];
        h.manager.refreshOffers();
        await settle();
        bridge.emit({ kind: "abort", callId: 1 });
        await settle();
        expect(h.offers).toEqual([
            { tabId: TAB, available: true },
            { tabId: TAB, available: false },
            { tabId: TAB, available: true },
            { tabId: TAB, available: false }
        ]);
    });

    it("F3: a top frame that connects after the offer was made is told again, only for the request's own origin", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(h.offers).toEqual([{ tabId: TAB, available: true }]);
        h.manager.onTopFramePageConnected(TAB, "https://other.example.com");
        h.manager.onTopFramePageConnected(TAB, null);
        h.manager.onTopFramePageConnected(TAB + 1, PAGE_ORIGIN);
        expect(h.offers).toHaveLength(1);
        h.manager.onTopFramePageConnected(TAB, PAGE_ORIGIN);
        expect(h.offers).toEqual([
            { tabId: TAB, available: true },
            { tabId: TAB, available: true }
        ]);
    });

    it("F3: a top frame that connects while nothing is offered is told nothing", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        h.manager.onTopFramePageConnected(TAB, PAGE_ORIGIN);
        bridge.emit({ kind: "abort", callId: 1 });
        await settle();
        h.manager.onTopFramePageConnected(TAB, PAGE_ORIGIN);
        expect(h.offers).toEqual([]);
    });

    it("F3: a request that ends with no offer shown sends nothing to the page", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        bridge.emit({ kind: "abort", callId: 1 });
        await settle();
        expect(h.offers).toEqual([]);
    });

    it("F3: every offer is exactly a tab and a boolean", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(click(h)).toBe(true);
        await settle();
        bridge.emit({ kind: "abort", callId: 1 });
        await settle();
        expect(h.offers.length).toBeGreaterThan(0);
        for (const offer of h.offers) {
            expect(Object.keys(offer).sort()).toEqual(["available", "tabId"]);
            expect(typeof offer.available).toBe("boolean");
        }
    });
});

describe("F3: click routing", () => {
    it("F3: a click on the icon of a tab with a listening request claims the call and opens the consent window", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(click(h, 0, true)).toBe(true);
        await settle();
        expect(claims(bridge)).toEqual([{ kind: "claim", callId: 1 }]);
        const { dialog } = await openConsentFromClick(h, bridge);
        expect(dialogStates(dialog)).toEqual([]);
        const context = dialog.posted.find(m => m.kind === "context");
        expect(context).toMatchObject({ op: "get", conditional: true, passwordsAvailable: true });
        expect(context.candidates).toHaveLength(1);
        expect(JSON.stringify(context)).not.toContain(enc(CRED));
    });

    it("F3: the consent context says whether the clicked frame has password matches, and only as a boolean", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        click(h, 3, false);
        await settle();
        const { dialog } = await openConsentFromClick(h, bridge);
        expect(dialog.posted.find(m => m.kind === "context")).toMatchObject({ conditional: true, passwordsAvailable: false });
    });

    it("F3: without credentials, or with no listening request in the tab, the click is not taken", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        expect(click(h)).toBe(false);
        expect(h.manager.offeredIconClick(TAB + 1, 0, false)).toBe(false);
        expect(claims(bridge)).toHaveLength(0);
    });

    it("F3: while the consent window is open, another click is not taken (it goes to the matches popup)", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        click(h);
        await settle();
        await openConsentFromClick(h, bridge);
        expect(click(h)).toBe(false);
    });
});

describe("F3: the consent window for a conditional request", () => {
    async function listeningWithCredential(passwordsFlag = false) {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({ rpc: findWith(state) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        click(h, 4, passwordsFlag);
        await settle();
        const consent = await openConsentFromClick(h, bridge);
        return { h, bridge, ...consent };
    }

    it("F3: Cancel returns the request to listening: the window closes, nothing is rejected, and a second click opens consent again", async () => {
        const { h, bridge, dialog, win } = await listeningWithCredential();
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(dialogStates(dialog).at(-1)).toEqual({ kind: "state", phase: "closed" });
        expect(h.windowsRemoved).toContain(win.id);
        expect(decisionsOf(bridge).some(m => m.d === "reject" || m.d === "fallthrough")).toBe(false);
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: true });

        expect(click(h)).toBe(true);
        await settle();
        const again = await openConsentFromClick(h, bridge);
        expect(again.win.id).not.toBe(win.id);
        expect(again.win.url).not.toBe(win.url);
    });

    it("F3: Use the browser returns the request to listening without refocusing the tab or falling through", async () => {
        const { h, bridge, dialog } = await listeningWithCredential();
        dialog.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        expect(h.tabsUpdated).toHaveLength(0);
        expect(decisionsOf(bridge).some(m => m.d === "fallthrough" || m.d === "reject")).toBe(false);
        expect(click(h)).toBe(true);
    });

    it("F3: closing the consent window returns the request to listening", async () => {
        const { h, win } = await listeningWithCredential();
        h.manager.onWindowRemoved(win.id);
        await settle();
        expect(click(h)).toBe(true);
    });

    it("F3: the consent page going away (its port drops) returns the request to listening", async () => {
        const { h, dialog } = await listeningWithCredential();
        dialog.disconnect();
        await settle();
        expect(click(h)).toBe(true);
    });

    it("F3: Show passwords returns the request to listening and opens the clicked frame's password matches", async () => {
        const { h, bridge, dialog } = await listeningWithCredential(true);
        dialog.emit({ kind: "decide", action: "showPasswords", trusted: true, focused: true });
        await settle();
        expect(h.shownMatches).toEqual([{ tabId: TAB, frameId: 4 }]);
        expect(dialogStates(dialog).at(-1)).toEqual({ kind: "state", phase: "closed" });
        expect(decisionsOf(bridge).some(m => m.d === "fallthrough" || m.d === "reject")).toBe(false);
        expect(click(h)).toBe(true);
    });

    it("F3: Show passwords is ignored when the frame has no password matches", async () => {
        const { h, dialog } = await listeningWithCredential(false);
        dialog.emit({ kind: "decide", action: "showPasswords", trusted: true, focused: true });
        await settle();
        expect(h.shownMatches).toEqual([]);
    });

    it("F3: approval gets the assertion, delivers it to the bridge as asserted, and the offer is withdrawn", async () => {
        const { h, bridge, dialog } = await listeningWithCredential();
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 0 } });
        await settle();
        const assert = h.rpcCalls.find(c => c.method === "GetPasskeyAssertion");
        expect(assert).toBeDefined();
        const result = bridge.posted.find(m => m.kind === "result");
        expect(result).toMatchObject({ kind: "result", callId: 1, d: "asserted" });
        expect(h.offers.at(-1)).toEqual({ tabId: TAB, available: false });
    });

    it("F3: a failure after approval is shown in the window, and the request returns to listening when the error is dismissed", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({
            rpc: (method: string) => (method === "FindPasskeys" ? { result: { passkeys: state.passkeys, databases: [] } } : { error: { message: "PASSKEY_INTERNAL" } })
        });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        click(h);
        await settle();
        const { dialog } = await openConsentFromClick(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 0 } });
        await settle();
        expect(dialogStates(dialog).at(-1)).toMatchObject({ kind: "state", phase: "error", errorCode: "PASSKEY_INTERNAL" });
        expect(decisionsOf(bridge).some(m => m.d === "reject")).toBe(false);
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(click(h)).toBe(true);
    });

    it("F3: after a failure, the error auto-dismisses after 30 s and the request listens again, without a reject", async () => {
        const state = { passkeys: [passkeyInfo()] };
        const h = buildHarness({
            rpc: (method: string) => (method === "FindPasskeys" ? { result: { passkeys: state.passkeys, databases: [] } } : { error: { message: "PASSKEY_INTERNAL" } })
        });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        getBegin(bridge);
        await settle();
        click(h);
        await settle();
        const { dialog } = await openConsentFromClick(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 0 } });
        await settle();
        h.fire(30000);
        await settle();
        expect(decisionsOf(bridge).some(m => m.d === "reject")).toBe(false);
        expect(click(h)).toBe(true);
    });

    it("F3: the cap ends a request that is in consent with fallthrough, and the window closes", async () => {
        const { h, bridge, win } = await listeningWithCredential();
        h.fire(CONDITIONAL_CAP_MS);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsRemoved).toContain(win.id);
    });

    it("F3: a modal request in the same position still rejects on Cancel (unchanged)", async () => {
        const h = buildHarness({ rpc: findWith({ passkeys: [passkeyInfo()] }) });
        const bridge = fakePort(bridgeSender(TAB));
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "get", opts: getOpts({ allowIds: [] }), hints: goodHints() });
        await settle();
        const { dialog } = await openConsentFromClick(h, bridge);
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
    });
});

describe("F3: a restart never resumes a listening request", () => {
    it("F3: a stored offered record is cleared at start, like the other requests", async () => {
        const h = buildHarness();
        const record: Partial<PasskeyRequest> & { requestId: string } = {
            requestId: randomBytes(16).toString("base64url"),
            state: PasskeyState.Offered,
            tabId: TAB,
            op: "get" as never,
            rpId: RP_ID,
            dialogWindowId: null,
            overrideTabId: null,
            createdAt: 0,
            expiresAt: 0
        };
        h.storageData[PASSKEY_REQUESTS_KEY] = { [record.requestId]: record };
        await h.manager.restoreAfterRestart();
        expect(h.storageData[PASSKEY_REQUESTS_KEY]).toEqual({});
        expect(h.offers).toEqual([]);
        expect(PAGE_ORIGIN).toBeTruthy();
    });
});
