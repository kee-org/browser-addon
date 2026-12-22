// The isolated-world bridge (PASSKEYS_PLAN 7.2, 6.3-6.5, 9.4, 9.6). It accepts the page's handshake, relays
// validated calls to the background and back, and enforces the claim protocol. It exits in any frame other
// than the top one (F-06). Ready, claim and decision messages from the background are honoured only when the
// call table allows them. Nothing from the page is trusted beyond the schema checks.
import { BridgeKind, Decided, Op, parseBackgroundToIsolated, parseIsolatedToBackground, parseMainToIsolated, parseIsolatedToMain, MainKind, type IsolatedToMain, type MainSignal } from "../messages";
import { RejectCode } from "../errors";
import { installHandshake, type HandshakeEvent } from "./handshake";
import { createBackgroundLink, type RuntimeApi } from "./backgroundLink";
import { createCallTable } from "./callState";

export const CALL_DEADLINE_MS = 2800;
// A conditional get (F3) that begins before the background is ready waits for it this long at most (F-21 is kept for modal calls).
export const READY_WAIT_MS = 1500;

export interface BridgeRealm {
    window: { top: unknown; addEventListener: (type: "message", fn: (e: HandshakeEvent) => void, capture: boolean) => void };
    location: { origin: string };
    isSecureContext?: boolean;
    document: { hasFocus(): boolean; visibilityState: string; prerendering?: boolean };
    navigator: { userActivation?: { isActive: boolean } };
    chrome?: { runtime?: RuntimeApi & { id?: string } };
    setTimeout(fn: () => void, ms: number): unknown;
}

interface MainPortLike {
    postMessage(message: unknown): void;
    addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
    start(): void;
}

// Starts the bridge in the realm. Returns false when this frame is not the top frame.
export function startBridge(realm: BridgeRealm): boolean {
    const win = realm.window;
    if (win.top !== win || !realm.chrome?.runtime) return false;
    const origin = realm.location.origin;
    const calls = createCallTable();
    // Conditional begins (F3) received before the background was ready, by call id, until it is ready or the wait ends.
    const waitingBegins = new Map<number, { msg: { callId: number; op: "create" | "get"; opts: unknown } }>();
    let mainPort: MainPortLike | null = null;
    let tok = "";
    let ready = false;

    const toMain = (message: IsolatedToMain | Record<string, unknown>) => {
        if (mainPort === null) return;
        const valid = parseIsolatedToMain(message);
        if (valid) mainPort.postMessage(valid);
    };
    const decide = (callId: number, d: "fallthrough" | "reject", code?: RejectCode) => {
        toMain(d === "fallthrough" ? { v: 1, tok, k: "decision", callId, d: Decided.Fallthrough } : { v: 1, tok, k: "decision", callId, d: Decided.Reject, code: code as RejectCode });
    };
    const toBackground = (message: unknown) => link.send(message);

    function hints() {
        const doc = realm.document;
        return {
            docOrigin: origin,
            secure: realm.isSecureContext === true,
            activation: realm.navigator.userActivation?.isActive ?? null,
            focused: doc.hasFocus(),
            visible: doc.visibilityState === "visible",
            isTop: true,
            prerendering: doc.prerendering === true
        };
    }

    function endCall(callId: number, reason: "fallthrough" | "reject") {
        decide(callId, reason, reason === "reject" ? RejectCode.NotAllowed : undefined);
    }

    function onDeadline(callId: number) {
        if (!calls.onDeadline(callId)) return;
        toBackground({ kind: BridgeKind.Abort, callId });
        endCall(callId, "fallthrough");
    }

    function onMainBegin(msg: { callId: number; op: "create" | "get"; opts: unknown }) {
        // A conditional get (F3) has no deadline: the user may click the field icon minutes later.
        const conditional = msg.op === Op.Get && (msg.opts as { mediation?: unknown }).mediation === "conditional";
        if (!ready) {
            // A conditional get made in the first moments of a page waits for the background (bounded).
            if (!conditional) return endCall(msg.callId, "fallthrough");
            waitingBegins.set(msg.callId, { msg });
            realm.setTimeout(() => {
                if (waitingBegins.delete(msg.callId)) endCall(msg.callId, "fallthrough");
            }, READY_WAIT_MS);
            return;
        }
        if (!calls.begin(msg.callId, Date.now(), Date.now() + CALL_DEADLINE_MS, conditional)) return;
        if (!conditional) realm.setTimeout(() => onDeadline(msg.callId), CALL_DEADLINE_MS);
        if (!toBackground({ kind: BridgeKind.Begin, callId: msg.callId, op: msg.op, opts: msg.opts, hints: hints() })) {
            calls.bgFallthrough(msg.callId);
            endCall(msg.callId, "fallthrough");
        }
    }

    // A signal (F6) is only a hint: it is relayed once the background is ready, and nothing is sent back to the page.
    function onMainSignal(msg: MainSignal) {
        if (!ready) return;
        const { v: _v, tok: _tok, k: _k, ...fields } = msg;
        toBackground({ kind: BridgeKind.Signal, ...fields });
    }

    function onMain(data: unknown) {
        const msg = parseMainToIsolated(data);
        if (!msg) return;
        if (msg.k === MainKind.Ping) {
            if (realm.chrome?.runtime?.id) toMain({ v: 1, tok, k: MainKind.Pong, n: msg.n });
            return;
        }
        if (msg.k === MainKind.Begin) return onMainBegin(msg);
        if (msg.k === MainKind.Signal) return onMainSignal(msg);
        if (msg.k === MainKind.Abort) {
            // The page gave up on a call that was still waiting for the background: it never begins.
            if (waitingBegins.delete(msg.callId)) return;
            if (calls.onMainAbort(msg.callId) !== "none") toBackground({ kind: BridgeKind.Abort, callId: msg.callId });
        }
    }

    function onBackground(data: unknown) {
        const msg = parseBackgroundToIsolated(data);
        if (!msg) return;
        switch (msg.kind) {
            case BridgeKind.Ready: {
                ready = true;
                const waiting = Array.from(waitingBegins.values());
                waitingBegins.clear();
                for (const w of waiting) onMainBegin(w.msg);
                return;
            }
            case BridgeKind.Claim:
                if (calls.claim(msg.callId, Date.now()) === "claimed") {
                    toMain({ v: 1, tok, k: MainKind.Decision, callId: msg.callId, d: Decided.Pending });
                    toBackground({ kind: BridgeKind.Claimed, callId: msg.callId });
                } else {
                    toBackground({ kind: BridgeKind.Refused, callId: msg.callId });
                }
                return;
            case BridgeKind.QueryFocus:
                toBackground({ kind: BridgeKind.FocusState, callId: msg.callId, focused: realm.document.hasFocus(), visible: realm.document.visibilityState === "visible" });
                return;
            case BridgeKind.Decision:
                // Kee is listening for a conditional call (F3): MAIN keeps waiting on its native call.
                if (msg.d === Decided.Pending && calls.bgPending(msg.callId)) toMain({ v: 1, tok, k: "decision", callId: msg.callId, d: Decided.Pending });
                // The background is the decision maker for a late fallthrough: it refocuses the page first (F-13) and
                // only then sends fallthrough. The bridge cannot check that focus itself; bgFallthrough accepts it while
                // waiting or once after a claim. Tests: src/tests/passkeys/refocus.test.ts and bridgeCallState.test.ts.
                if (msg.d === Decided.Fallthrough && calls.bgFallthrough(msg.callId)) endCall(msg.callId, "fallthrough");
                if (msg.d === Decided.Reject && calls.bgReject(msg.callId)) decide(msg.callId, "reject", msg.code);
                return;
            case BridgeKind.Result:
                if (calls.bgResult(msg.callId)) forwardResult(msg as unknown as { callId: number } & Record<string, unknown>);
                return;
        }
    }

    // A result that does not validate for MAIN is replaced by a reject: after claim, silence would hang the page.
    function forwardResult(msg: { callId: number } & Record<string, unknown>) {
        const { kind: _kind, ...fields } = msg;
        const valid = parseIsolatedToMain({ ...fields, v: 1, tok, k: MainKind.Decision });
        if (valid && mainPort !== null) return mainPort.postMessage(valid);
        decide(msg.callId, "reject", RejectCode.NotAllowed);
    }

    function onBackgroundDisconnect() {
        ready = false;
        const waiting = Array.from(waitingBegins.keys());
        waitingBegins.clear();
        for (const callId of waiting) endCall(callId, "fallthrough");
        for (const outcome of calls.disconnect()) endCall(outcome.callId, outcome.outcome);
    }

    const link = createBackgroundLink(
        realm.chrome.runtime,
        { onMessage: onBackground, onDisconnect: onBackgroundDisconnect, visible: () => realm.document.visibilityState === "visible" },
        { setTimer: (fn, ms) => realm.setTimeout(fn, ms) }
    );

    installHandshake(win, win, origin, (port, token) => {
        const main = port as MainPortLike;
        mainPort = main;
        tok = token;
        main.addEventListener("message", e => onMain(e.data));
        main.start();
        main.postMessage({ v: 1, tok, k: "ack" });
    });
    link.ensure();
    return true;
}
