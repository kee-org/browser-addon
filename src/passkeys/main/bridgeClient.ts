// The MAIN-world end of the page bridge (PASSKEYS_PLAN 7.2, 7.3, 9.6, 10.1). It keeps one MessagePort to the
// isolated bridge, established by an acknowledged handshake. It answers nothing to the page and uses only the
// captured intrinsics. Callbacks replace promise chaining, so page-patched Promise.prototype.then is never used.
import { base64urlEncode } from "../base64url";
import { HS_TAG } from "../constants";
import { Decided, MainKind, parseIsolatedToMain, type IsolatedToMain } from "../messages";
import { readPlainObject, type PlainCreateOptions, type PlainGetOptions } from "../optionsSchema";
import type { Intrinsics, MessagePortLike } from "./intrinsics";

export { HS_TAG };
export const PING_TIMEOUT_MS = 150;
export const DEAD_AFTER_MS = 10000;
export const BACKSTOP_MS = 3200;
export const HANDSHAKE_MIN_GAP_MS = 500;
// Handshake attempts at 0, 100, 400 and 1500 ms after start (7.2 step 5).
export const HANDSHAKE_SCHEDULE_MS = [100, 300, 1100];
// A conditional get (F3) that is called while the handshake is still in flight waits for it this long at most.
export const CONNECT_WAIT_MS = 1500;

export type Decision = Extract<IsolatedToMain, { k: MainKind.Decision }>;
export type Opts = PlainCreateOptions | PlainGetOptions;

export interface BridgeClient {
    // True when a port is established and the bridge is not marked dead. May start a handshake retry.
    canUse(): boolean;
    // While the first handshake is in flight, calls `done` once the port is established, or after `ms` at the latest.
    // Returns false (and never calls done) when there is no handshake to wait for.
    whenReady(done: () => void, ms: number): boolean;
    ping(done: (alive: boolean) => void): void;
    nextCallId(): number;
    begin(callId: number, op: "create" | "get", opts: Opts, onDecision: (decision: Decision) => void): void;
    abort(callId: number): void;
    // Fire-and-forget (F6): posts a validated-by-shape signal to the bridge. Nothing is answered.
    signal(message: Record<string, unknown>): void;
}

interface Handler {
    onDecision: (decision: Decision) => void;
    timer: unknown;
    pending: boolean;
}

// Only the handshake's acknowledgement is not an isolated-to-MAIN decision or pong.
function isAck(data: unknown, tok: string): boolean {
    const o = readPlainObject(data, ["v", "tok", "k"]);
    return o !== null && o.v === 1 && o.tok === tok && o.k === "ack";
}

export function createBridgeClient(I: Intrinsics, origin: string, tok: string, now = () => I.now()): BridgeClient & { start(): void } {
    let port: MessagePortLike | null = null;
    let deadUntil = -Infinity;
    let lastHandshake = -Infinity;
    const channels: MessagePortLike[] = [];
    const readyWaiters = new Set<() => void>();
    const pings = new Map<number, { timer: unknown; done: (alive: boolean) => void }>();
    const handlers = new Map<number, Handler>();
    let pingSeq = 0;
    let callSeq = 0;

    function attempt(): void {
        lastHandshake = now();
        const channel = new I.MessageChannel();
        const candidate = channel.port1;
        channels.push(candidate);
        I.portListen(candidate, event => onChannelMessage(candidate, event.data));
        I.portStart(candidate);
        I.windowPostMessage({ $: HS_TAG, v: 1, tok }, origin, [channel.port2]);
    }

    // The first acknowledged channel wins; the others are closed. Acks may arrive after a retry.
    function establish(candidate: MessagePortLike): void {
        port = candidate;
        for (const other of channels) {
            if (other !== candidate) I.portClose(other);
        }
        channels.length = 0;
        channels.push(candidate);
        for (const wake of Array.from(readyWaiters)) wake();
    }

    function onChannelMessage(from: MessagePortLike, data: unknown): void {
        if (port === null) {
            if (isAck(data, tok)) establish(from);
            return;
        }
        if (from !== port) return;
        route(data);
    }

    function route(data: unknown): void {
        const msg = parseIsolatedToMain(data);
        if (!msg) return;
        if (msg.k === MainKind.Pong) return settlePing(msg.n);
        if (msg.k === MainKind.Decision) deliver(msg);
    }

    function settlePing(n: number): void {
        const waiting = pings.get(n);
        if (!waiting) return;
        pings.delete(n);
        I.clearTimer(waiting.timer);
        waiting.done(true);
    }

    function deliver(msg: Decision): void {
        const handler = handlers.get(msg.callId);
        if (!handler) return;
        if (msg.d === Decided.Pending) {
            I.clearTimer(handler.timer);
            handler.pending = true;
            handler.onDecision(msg);
            return;
        }
        handlers.delete(msg.callId);
        I.clearTimer(handler.timer);
        handler.onDecision(msg);
    }

    function backstop(callId: number): void {
        const handler = handlers.get(callId);
        if (!handler || handler.pending) return;
        handlers.delete(callId);
        handler.onDecision({ v: 1, tok, k: MainKind.Decision, callId, d: Decided.Fallthrough } as Decision);
    }

    function maybeHandshake(): void {
        if (port === null && now() - lastHandshake >= HANDSHAKE_MIN_GAP_MS) attempt();
    }

    return {
        start() {
            attempt();
            for (const delay of HANDSHAKE_SCHEDULE_MS) {
                I.setTimer(() => {
                    if (port === null) attempt();
                }, delay);
            }
        },
        canUse() {
            if (port === null) {
                maybeHandshake();
                return false;
            }
            return now() >= deadUntil;
        },
        whenReady(done, ms) {
            if (port !== null) return false;
            let timer: unknown = null;
            const wake = () => {
                if (!readyWaiters.delete(wake)) return;
                I.clearTimer(timer);
                done();
            };
            timer = I.setTimer(() => {
                if (readyWaiters.delete(wake)) done();
            }, ms);
            readyWaiters.add(wake);
            maybeHandshake();
            return true;
        },
        ping(done) {
            if (port === null) return done(false);
            const n = ++pingSeq;
            const timer = I.setTimer(() => {
                if (!pings.delete(n)) return;
                deadUntil = now() + DEAD_AFTER_MS;
                done(false);
            }, PING_TIMEOUT_MS);
            pings.set(n, { timer, done });
            I.portPost(port, { v: 1, tok, k: "ping", n });
        },
        nextCallId() {
            return ++callSeq;
        },
        begin(callId, op, opts, onDecision) {
            if (port === null) return;
            // A conditional get (F3) has no backstop: the user may click the field icon minutes later.
            const conditional = op === "get" && (opts as PlainGetOptions).mediation === "conditional";
            const timer = conditional ? null : I.setTimer(() => backstop(callId), BACKSTOP_MS);
            handlers.set(callId, { onDecision, timer, pending: false });
            I.portPost(port, { v: 1, tok, k: "begin", callId, op, opts });
        },
        signal(message) {
            if (port !== null) I.portPost(port, { v: 1, tok, k: MainKind.Signal, ...message });
        },
        abort(callId) {
            const handler = handlers.get(callId);
            if (!handler) return;
            handlers.delete(callId);
            I.clearTimer(handler.timer);
            if (port !== null) I.portPost(port, { v: 1, tok, k: "abort", callId });
        }
    } as BridgeClient & { start(): void };
}

export function newToken(I: Intrinsics): string {
    return base64urlEncode(I.randomBytes(16));
}
