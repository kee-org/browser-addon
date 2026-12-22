import { describe, expect, it, vi } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { HS_TAG } from "../../passkeys/constants";
import { startBridge, type BridgeRealm } from "../../passkeys/bridge/bridge";
import { bytes, filled } from "./harness/mainRealm";

// WP5 bridge glue tests: the handshake, ping, ready gating, claim protocol and result forwarding with fake
// window, page port and background port (PASSKEYS_PLAN 7.2, 9.4, 9.6, F-05, F-06, F-21).
const TOK = base64urlEncode(bytes(...Array.from({ length: 16 }, (_, i) => i + 3)));
const ORIGIN = "https://example.com";

function fakePort() {
    const listeners: ((e: { data: unknown }) => void)[] = [];
    const sent: any[] = [];
    return {
        sent,
        port: {
            postMessage: (m: unknown) => sent.push(m),
            addEventListener: (_t: string, fn: (e: { data: unknown }) => void) => listeners.push(fn),
            start: () => undefined,
            disconnect: () => undefined,
            deliver: (data: unknown) => listeners.forEach(fn => fn({ data }))
        }
    };
}

function setup(options: { runtimeId?: string | null } = {}) {
    let handshake: ((e: any) => void) | null = null;
    const page = fakePort();
    const bg = fakePort();
    const timers: { fn: () => void; ms: number }[] = [];
    const connections: string[] = [];
    const window: any = { top: null, addEventListener: (_t: string, fn: any) => (handshake = fn) };
    window.top = window;
    const realm: BridgeRealm = {
        window,
        location: { origin: ORIGIN },
        isSecureContext: true,
        document: { hasFocus: () => true, visibilityState: "visible" },
        navigator: { userActivation: { isActive: true } },
        chrome: {
            runtime: {
                id: options.runtimeId === null ? undefined : options.runtimeId ?? "ext",
                connect: ({ name }: { name: string }) => {
                    connections.push(name);
                    return {
                        postMessage: (m: unknown) => bg.port.postMessage(m),
                        onMessage: { addListener: (fn: any) => (bgDeliver = fn) },
                        onDisconnect: { addListener: (fn: any) => (bgDisconnect = fn) }
                    };
                }
            } as any
        },
        setTimeout: (fn, ms) => {
            timers.push({ fn, ms });
            return timers.length;
        }
    };
    let bgDeliver: (m: unknown) => void = () => undefined;
    let bgDisconnect: () => void = () => undefined;
    const started = startBridge(realm);
    const shake = () => handshake!({ source: window, origin: ORIGIN, data: { $: HS_TAG, v: 1, tok: TOK }, ports: [page.port], stopImmediatePropagation: () => undefined });
    return { started, shake, page, bg, timers, connections, toBg: (m: unknown) => bgDeliver(m), disconnectBg: () => bgDisconnect() };
}

describe("bridge glue", () => {
    it("exits in a subframe and makes no connection", () => {
        const s = setup();
        const sub: any = { top: {}, addEventListener: () => undefined };
        expect(startBridge({ ...(s as any), window: sub } as any)).toBe(false);
    });

    it("connects to the background on start, with the passkeyBridge port name", () => {
        const s = setup();
        expect(s.started).toBe(true);
        expect(s.connections).toEqual(["passkeyBridge"]);
    });

    it("answers ping with pong only while the extension context is alive", () => {
        const alive = setup();
        alive.shake();
        alive.page.port.deliver({ v: 1, tok: TOK, k: "ping", n: 5 });
        expect(alive.page.sent).toContainEqual({ v: 1, tok: TOK, k: "ack" });
        expect(alive.page.sent).toContainEqual({ v: 1, tok: TOK, k: "pong", n: 5 });
        const dead = setup({ runtimeId: null });
        dead.shake();
        dead.page.port.deliver({ v: 1, tok: TOK, k: "ping", n: 6 });
        expect(dead.page.sent.filter(m => m.k === "pong")).toHaveLength(0);
    });

    it("F-21: a begin before the background's ready falls through at once and sends nothing to the background", () => {
        const s = setup();
        s.shake();
        const getOpts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: null, unsupportedExtensions: false, hasSignal: false };
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 1, op: "get", opts: getOpts });
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 1, d: "fallthrough" });
        expect(s.bg.sent).toHaveLength(0);
    });

    it("F-05: a begin after ready is forwarded with the hints, then claimed and answered pending", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        const opts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: null, unsupportedExtensions: false, hasSignal: false };
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 2, op: "get", opts });
        expect(s.bg.sent[0]).toMatchObject({ kind: "begin", callId: 2, hints: { docOrigin: ORIGIN, isTop: true } });
        s.toBg({ kind: "claim", callId: 2 });
        expect(s.bg.sent).toContainEqual({ kind: "claimed", callId: 2 });
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 2, d: "pending" });
    });

    it("F-05: a claim for a call the bridge no longer waits on is refused and nothing reaches the page", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        s.toBg({ kind: "claim", callId: 9 });
        expect(s.bg.sent).toContainEqual({ kind: "refused", callId: 9 });
        expect(s.page.sent.filter(m => m.k === "decision")).toHaveLength(0);
    });

    it("9.6: a result is forwarded only for a claimed call, and a late one is dropped", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        const opts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: null, unsupportedExtensions: false, hasSignal: false };
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 3, op: "get", opts });
        const result = {
            kind: "result", callId: 3, d: "asserted", id: base64urlEncode(filled(4)), rawId: base64urlEncode(filled(4)),
            clientDataJSON: base64urlEncode(bytes(1)), authenticatorData: base64urlEncode(filled(37)),
            signature: base64urlEncode(filled(70)), userHandle: null
        };
        s.toBg(result);
        expect(s.page.sent.filter(m => m.k === "decision" && m.d === "asserted")).toHaveLength(0);
        s.toBg({ kind: "claim", callId: 3 });
        s.toBg(result);
        expect(s.page.sent).toContainEqual(expect.objectContaining({ k: "decision", callId: 3, d: "asserted", id: result.id }));
        s.toBg(result);
        expect(s.page.sent.filter(m => m.k === "decision" && m.d === "asserted")).toHaveLength(1);
    });

    it("9.6: a background reject after a claim is forwarded with its code", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        const opts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: null, unsupportedExtensions: false, hasSignal: false };
        const createOpts = {
            rpIdRequested: null, rpName: "x", userId: base64urlEncode(bytes(1)), userName: "a", userDisplayName: "a",
            challenge: base64urlEncode(filled(8)), algs: [-7], timeoutMs: null, excludeIds: [], attestation: null,
            attachment: null, residentKey: null, requireResidentKey: null, userVerification: null, credProps: false,
            unsupportedExtensions: false, hasSignal: false
        };
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 4, op: "create", opts: createOpts });
        s.toBg({ kind: "claim", callId: 4 });
        s.toBg({ kind: "decision", callId: 4, d: "reject", code: "InvalidStateError" });
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 4, d: "reject", code: "InvalidStateError" });
        void opts;
    });

    it("9.4: a background disconnect fails a claimed call with NotAllowedError and a waiting one with fallthrough", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        const opts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: null, unsupportedExtensions: false, hasSignal: false };
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 5, op: "get", opts });
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 6, op: "get", opts });
        s.toBg({ kind: "claim", callId: 6 });
        s.disconnectBg();
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 5, d: "fallthrough" });
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 6, d: "reject", code: "NotAllowedError" });
    });
});

describe("F3: the bridge has no deadline for a conditional get", () => {
    const condOpts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: "conditional", unsupportedExtensions: false, hasSignal: false };
    const modalOpts = { ...condOpts, mediation: null };

    it("F3: a conditional get begin arms no deadline timer, while a modal get still arms the 2800 ms one", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 1, op: "get", opts: condOpts });
        expect(s.bg.sent[0]).toMatchObject({ kind: "begin", callId: 1 });
        expect(s.timers.filter(t => t.ms === 2800)).toHaveLength(0);
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 2, op: "get", opts: modalOpts });
        expect(s.timers.filter(t => t.ms === 2800)).toHaveLength(1);
    });

    it("F3: a conditional call is claimed long after the deadline would have passed", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        const now = Date.now();
        const spy = vi.spyOn(Date, "now").mockReturnValue(now);
        try {
            s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 3, op: "get", opts: condOpts });
            spy.mockReturnValue(now + 60_000);
            s.toBg({ kind: "claim", callId: 3 });
            expect(s.bg.sent).toContainEqual({ kind: "claimed", callId: 3 });
            expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 3, d: "pending" });
            expect(s.page.sent.filter(m => m.k === "decision" && m.d === "fallthrough")).toHaveLength(0);
        } finally {
            spy.mockRestore();
        }
    });
});

describe("F3: pending for a conditional call, and repeated claims", () => {
    const condOpts = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: "conditional", unsupportedExtensions: false, hasSignal: false };
    const modalOpts = { ...condOpts, mediation: null };

    it("F3: a pending decision from the background is forwarded to the page for a live conditional call only", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 1, op: "get", opts: condOpts });
        s.toBg({ kind: "decision", callId: 1, d: "pending" });
        expect(s.page.sent).toContainEqual({ v: 1, tok: TOK, k: "decision", callId: 1, d: "pending" });
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 2, op: "get", opts: modalOpts });
        s.toBg({ kind: "decision", callId: 2, d: "pending" });
        expect(s.page.sent.filter(m => m.callId === 2 && m.d === "pending")).toHaveLength(0);
    });

    it("F3: a pending decision for a call that is gone reaches nothing", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        s.toBg({ kind: "decision", callId: 9, d: "pending" });
        expect(s.page.sent).toHaveLength(1); // the handshake acknowledgement only
    });

    it("F3: a conditional call can be claimed again after it was claimed, and a claim after its abort is refused", () => {
        const s = setup();
        s.shake();
        s.toBg({ kind: "ready" });
        s.page.port.deliver({ v: 1, tok: TOK, k: "begin", callId: 4, op: "get", opts: condOpts });
        s.toBg({ kind: "claim", callId: 4 });
        s.toBg({ kind: "claim", callId: 4 });
        expect(s.bg.sent.filter(m => m.kind === "claimed" && m.callId === 4)).toHaveLength(2);
        expect(s.bg.sent.filter(m => m.kind === "refused" && m.callId === 4)).toHaveLength(0);
        s.page.port.deliver({ v: 1, tok: TOK, k: "abort", callId: 4 });
        s.toBg({ kind: "claim", callId: 4 });
        expect(s.bg.sent.at(-1)).toEqual({ kind: "refused", callId: 4 });
    });
});
