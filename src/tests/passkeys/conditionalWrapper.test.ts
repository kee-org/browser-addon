import { afterEach, describe, expect, it } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { BACKSTOP_MS, HS_TAG, createBridgeClient, newToken } from "../../passkeys/main/bridgeClient";
import { installWrapper } from "../../passkeys/main/wrapper";
import { builtinRealm, bytes, filled, intrinsicsFor } from "./harness/mainRealm";

// F3 (conditional mediation) in the MAIN wrapper. The native get is a fake that honours its signal the way the browser
// does: it rejects with the signal's reason when aborted, and resolves only when the test says so. The bridge is
// simulated over real Node MessagePorts, as in wrapper.test.ts, so the handshake, ping, begin and abort paths are real.

const ORIGIN = "https://example.com";
let openPorts: MessagePort[] = [];
afterEach(() => {
    for (const port of openPorts) port.close();
    openPorts = [];
});

interface Harness {
    realm: Record<string, any>;
    container: any;
    proto: any;
    nativeCalls: { self: unknown; args: any[]; resolve: (v: unknown) => void; reject: (e: unknown) => void }[];
    begins: any[];
    aborts: any[];
    // Sends a decision (Kee's answer) for a call the wrapper has begun.
    decide: (callId: number, decision: Record<string, unknown>) => void;
}

function harness(options: { pongs?: boolean } = {}): Harness {
    const nativeCalls: Harness["nativeCalls"] = [];
    const begins: any[] = [];
    const aborts: any[] = [];
    const replies = new Map<number, { reply: (m: unknown) => void; tok: string }>();
    const win: any = {};
    win.top = win;
    win.addEventListener = () => undefined;
    win.postMessage = (msg: any, _origin: string, transfer: any[]) => {
        if (!msg || msg.$ !== HS_TAG) return;
        const port = transfer[0] as MessagePort;
        openPorts.push(port);
        port.addEventListener("message", (event: any) => {
            const data = event.data;
            const reply = (m: unknown) => port.postMessage(m);
            if (data.k === "ping" && options.pongs !== false) return reply({ v: 1, tok: msg.tok, k: "pong", n: data.n });
            if (data.k === "begin") {
                begins.push(data);
                replies.set(data.callId, { reply, tok: msg.tok });
            }
            if (data.k === "abort") aborts.push(data);
        });
        port.start();
        port.postMessage({ v: 1, tok: msg.tok, k: "ack" });
    };
    class PublicKeyCredential {}
    class AuthenticatorAttestationResponse {}
    class AuthenticatorAssertionResponse {}
    class CredentialsContainer {}
    const proto = CredentialsContainer.prototype as any;
    proto.create = function () {
        throw new Error("create is not under test");
    };
    proto.get = function (...args: any[]) {
        let resolve: (v: unknown) => void = () => undefined;
        let reject: (e: unknown) => void = () => undefined;
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        const signal = args[0] && args[0].signal;
        nativeCalls.push({ self: this, args, resolve, reject });
        if (signal) {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener("abort", () => reject(signal.reason));
        }
        return promise;
    };
    const realm = builtinRealm({
        window: win,
        isSecureContext: true,
        location: { origin: ORIGIN },
        PublicKeyCredential,
        AuthenticatorAttestationResponse,
        AuthenticatorAssertionResponse,
        CredentialsContainer
    });
    return {
        realm,
        container: new CredentialsContainer(),
        proto,
        nativeCalls,
        begins,
        aborts,
        decide: (callId, decision) => {
            const r = replies.get(callId);
            if (!r) throw new Error(`no begin for call ${callId}`);
            r.reply({ v: 1, tok: r.tok, k: "decision", callId, ...decision });
        }
    };
}

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const condOpts = (extra: Record<string, unknown> = {}) => ({ publicKey: { challenge: filled(16), rpId: "example.com" }, mediation: "conditional", ...extra });
const pending = { d: "pending" };
const rejectDecision = { d: "reject", code: "NotAllowedError" };
const fallthrough = { d: "fallthrough" };
const RAW_ID = base64urlEncode(filled(32, 4));
const assertion = {
    d: "asserted",
    id: RAW_ID,
    rawId: RAW_ID,
    clientDataJSON: base64urlEncode(bytes(1, 2, 3)),
    authenticatorData: base64urlEncode(filled(37, 8)),
    signature: base64urlEncode(filled(70, 9)),
    userHandle: null
};

// Installs the wrapper and waits for the handshake. The page then calls get, which is the same for every test below.
async function ready(options: { pongs?: boolean } = {}) {
    const h = harness(options);
    installWrapper(h.realm);
    await tick();
    return h;
}

describe("F3: conditional get race (MAIN wrapper)", () => {
    it("F3: Kee asserted first resolves the page with Kee's credential; the native call is aborted and its AbortError never reaches the page", async () => {
        const h = await ready();
        const p = h.proto.get.call(h.container, condOpts());
        await tick();
        expect(h.begins).toHaveLength(1);
        h.decide(h.begins[0].callId, pending);
        h.decide(h.begins[0].callId, assertion);
        const cred: any = await p;
        expect(cred).toBeInstanceOf(h.realm.PublicKeyCredential);
        expect(cred.id).toBe(RAW_ID);
        expect(h.nativeCalls[0].args[0].signal.aborted).toBe(true);
        await tick();
        expect(h.aborts).toHaveLength(0);
    });

    it("F3: the native call settles first with a resolve: the page gets that result, the bridge is told to abort, and a later Kee assertion changes nothing", async () => {
        const h = await ready();
        const p = h.proto.get.call(h.container, condOpts());
        await tick();
        h.decide(h.begins[0].callId, pending);
        h.nativeCalls[0].resolve("native-get");
        expect(await p).toBe("native-get");
        await tick();
        expect(h.aborts).toHaveLength(1);
        expect(h.aborts[0].callId).toBe(h.begins[0].callId);
        h.decide(h.begins[0].callId, assertion);
        await tick();
        expect(await p).toBe("native-get");
    });

    it("F3: the native call rejects first with a non-abort error: the page gets that same rejection and the bridge is told to abort", async () => {
        const h = await ready();
        const p = h.proto.get.call(h.container, condOpts());
        await tick();
        h.decide(h.begins[0].callId, pending);
        const err = new DOMException("not allowed", "NotAllowedError");
        h.nativeCalls[0].reject(err);
        await expect(p).rejects.toBe(err);
        await tick();
        expect(h.aborts).toHaveLength(1);
    });

    it("F3: the page aborts before the begin is sent: the page gets the native rejection with the page's reason, and no begin is sent", async () => {
        const h = await ready();
        const controller = new AbortController();
        const p = h.proto.get.call(h.container, condOpts({ signal: controller.signal }));
        controller.abort();
        const reason = controller.signal.reason;
        await expect(p).rejects.toBe(reason);
        await tick();
        expect(h.begins).toHaveLength(0);
        expect(h.aborts).toHaveLength(0);
    });

    it("F3: the page aborts while Kee has not answered: the native call is aborted, the bridge is told, and the page gets the native rejection", async () => {
        const h = await ready();
        const controller = new AbortController();
        const p = h.proto.get.call(h.container, condOpts({ signal: controller.signal }));
        await tick();
        expect(h.begins).toHaveLength(1);
        controller.abort();
        const reason = controller.signal.reason;
        await expect(p).rejects.toBe(reason);
        expect(h.nativeCalls[0].args[0].signal.aborted).toBe(true);
        await tick();
        expect(h.aborts.map(a => a.callId)).toEqual([h.begins[0].callId]);
    });

    it("F3: the page aborts after Kee said pending: the page gets the native rejection, and a late Kee assertion cannot resolve it", async () => {
        const h = await ready();
        const controller = new AbortController();
        const p = h.proto.get.call(h.container, condOpts({ signal: controller.signal }));
        await tick();
        h.decide(h.begins[0].callId, pending);
        controller.abort();
        const reason = controller.signal.reason;
        await expect(p).rejects.toBe(reason);
        h.decide(h.begins[0].callId, assertion);
        await tick();
        await expect(p).rejects.toBe(reason);
    });

    it("F3: Kee fallthrough stops Kee being listened to, and the native result is used", async () => {
        const h = await ready();
        const p = h.proto.get.call(h.container, condOpts());
        await tick();
        h.decide(h.begins[0].callId, fallthrough);
        h.decide(h.begins[0].callId, assertion);
        await tick();
        h.nativeCalls[0].resolve("native-get");
        expect(await p).toBe("native-get");
    });

    it("F3: Kee reject is ignored: the page keeps waiting on the native call", async () => {
        const h = await ready();
        const p = h.proto.get.call(h.container, condOpts());
        await tick();
        let settled = false;
        p.then(() => (settled = true), () => (settled = true));
        h.decide(h.begins[0].callId, rejectDecision);
        await tick(40);
        expect(settled).toBe(false);
        h.nativeCalls[0].resolve("native-get");
        expect(await p).toBe("native-get");
    });

    it("F3: with no answer from the bridge to the ping, the native call alone decides and no begin is sent", async () => {
        const h = await ready({ pongs: false });
        const p = h.proto.get.call(h.container, condOpts());
        await tick(200);
        h.nativeCalls[0].resolve("native-get");
        expect(await p).toBe("native-get");
        expect(h.begins).toHaveLength(0);
    });

    it("F3: the native call receives the page's options with only the signal replaced, on the same receiver", async () => {
        const h = await ready();
        const controller = new AbortController();
        const opts: any = condOpts({ signal: controller.signal });
        const p = h.proto.get.call(h.container, opts);
        await tick();
        const sent = h.nativeCalls[0].args[0];
        expect(h.nativeCalls[0].self).toBe(h.container);
        expect(h.nativeCalls[0].args).toHaveLength(1);
        expect(Object.keys(sent).sort()).toEqual(Object.keys(opts).sort());
        expect(sent.publicKey).toBe(opts.publicKey);
        expect(sent.mediation).toBe("conditional");
        expect(sent.signal).not.toBe(controller.signal);
        expect(sent.signal).toBeInstanceOf(AbortSignal);
        expect(sent.signal.aborted).toBe(false);
        h.nativeCalls[0].resolve("native-get");
        await p;
    });

    it("F3: a page signal that is already aborted runs the native call with the page's own options and sends no begin", async () => {
        const h = await ready();
        const controller = new AbortController();
        controller.abort();
        const opts: any = condOpts({ signal: controller.signal });
        h.proto.get.call(h.container, opts).catch(() => undefined);
        expect(h.nativeCalls).toHaveLength(1);
        expect(h.nativeCalls[0].args[0]).toBe(opts);
        await tick();
        expect(h.begins).toHaveLength(0);
    });

    it("F3: silent mediation still falls through to the native call with the page's options, with no begin", async () => {
        const h = await ready();
        const opts: any = { publicKey: { challenge: filled(16), rpId: "example.com" }, mediation: "silent" };
        h.proto.get.call(h.container, opts);
        expect(h.nativeCalls[0].args[0]).toBe(opts);
        await tick();
        expect(h.begins).toHaveLength(0);
    });
});

describe("F3: MAIN bridge client timers", () => {
    it("F3: a conditional get arms no backstop timer, and a modal get still arms the backstop", async () => {
        const timers: { fn: () => void; ms: number }[] = [];
        const base = intrinsicsFor(builtinRealm());
        const tok = newToken(base);
        const I = {
            ...base,
            setTimer: (fn: () => void, ms: number) => {
                timers.push({ fn, ms });
                return timers.length;
            },
            clearTimer: () => undefined,
            // The bridge side of the handshake: acknowledge on the channel the client offers.
            windowPostMessage: (_msg: unknown, _origin: string, transfer: any[]) => {
                const bridgeEnd = transfer[0] as MessagePort;
                openPorts.push(bridgeEnd);
                bridgeEnd.postMessage({ v: 1, tok, k: "ack" });
            }
        };
        const client = createBridgeClient(I as any, ORIGIN, tok);
        client.start();
        await tick();
        const decisions: unknown[] = [];
        const condOptions = { rpIdRequested: null, challenge: base64urlEncode(filled(8)), timeoutMs: null, allowIds: [], userVerification: null, mediation: "conditional", unsupportedExtensions: false, hasSignal: false };
        client.begin(client.nextCallId(), "get", condOptions as any, d => decisions.push(d));
        expect(timers.filter(t => t.ms === BACKSTOP_MS)).toHaveLength(0);
        client.begin(client.nextCallId(), "get", { ...condOptions, mediation: null } as any, d => decisions.push(d));
        expect(timers.filter(t => t.ms === BACKSTOP_MS)).toHaveLength(1);
    });
});
