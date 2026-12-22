import { afterEach, describe, expect, it } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { HS_TAG } from "../../passkeys/main/bridgeClient";
import { installWrapper, inIsolatedWorld } from "../../passkeys/main/wrapper";
import { builtinRealm, bytes, filled } from "./harness/mainRealm";

// WP5 wrapper tests (PASSKEYS_PLAN 16.1 wrapper.test.ts) with a jsdom-free fake DOM. The page realm has fake
// WebAuthn classes and native create/get that record their receiver and arguments. The bridge is simulated
// over real Node MessagePorts, so the wrapper's real handshake, ping and begin paths run.

const ORIGIN = "https://example.com";
let openPorts: MessagePort[] = [];
afterEach(() => {
    for (const port of openPorts) port.close();
    openPorts = [];
});

type Script = {
    // "ack": accept the handshake. "silent": never acknowledge (the bridge is dead).
    handshake: "ack" | "silent";
    onBegin?: (msg: any, reply: (m: unknown) => void) => void;
    onAbort?: (msg: any) => void;
    pongs?: boolean;
};

function makeRealm(script: Script) {
    const nativeCalls: { self: unknown; args: unknown[] }[] = [];
    const window: any = {};
    window.top = window;
    window.addEventListener = () => undefined;
    window.postMessage = (msg: any, origin: string, transfer: any[]) => {
        if (!msg || msg.$ !== HS_TAG || script.handshake === "silent") return;
        const port = transfer[0] as MessagePort;
        openPorts.push(port);
        port.addEventListener("message", (event: any) => bridgeSees(port, event.data, msg.tok));
        port.start();
        port.postMessage({ v: 1, tok: msg.tok, k: "ack" });
    };
    const bridgeSees = (port: MessagePort, data: any, tok: string) => {
        const reply = (m: unknown) => port.postMessage(m);
        if (data.k === "ping" && script.pongs !== false) return reply({ v: 1, tok, k: "pong", n: data.n });
        if (data.k === "begin") return script.onBegin?.({ ...data, tok }, reply);
        if (data.k === "abort") return script.onAbort?.(data);
        return undefined;
    };
    class PublicKeyCredential {}
    Object.defineProperty(PublicKeyCredential.prototype, Symbol.toStringTag, { value: "PublicKeyCredential", configurable: true });
    class AuthenticatorAttestationResponse {}
    class AuthenticatorAssertionResponse {}
    class CredentialsContainer {}
    const proto = CredentialsContainer.prototype as any;
    proto.create = function (...args: unknown[]) {
        nativeCalls.push({ self: this, args });
        return Promise.resolve("native-create");
    };
    proto.get = function (...args: unknown[]) {
        nativeCalls.push({ self: this, args });
        return Promise.resolve("native-get");
    };
    const realm = builtinRealm({
        window,
        isSecureContext: true,
        location: { origin: ORIGIN },
        PublicKeyCredential,
        AuthenticatorAttestationResponse,
        AuthenticatorAssertionResponse,
        CredentialsContainer
    });
    return { realm, nativeCalls, container: new CredentialsContainer() as any, proto };
}

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const challengeOpts = () => ({ publicKey: { rp: { id: "example.com", name: "E" }, user: { id: bytes(1), name: "a", displayName: "a" }, challenge: filled(16), pubKeyCredParams: [{ type: "public-key", alg: -7 }] } });
const getOpts = () => ({ publicKey: { challenge: filled(16), rpId: "example.com" } });

describe("wrapper installation", () => {
    it("replaces only create and get on the prototype, with the native attributes", () => {
        const { realm, proto } = makeRealm({ handshake: "silent" });
        const before = { store: proto.store };
        expect(installWrapper(realm)).toBe(true);
        for (const name of ["create", "get"]) {
            const d = Object.getOwnPropertyDescriptor(proto, name)!;
            expect(d.writable && d.enumerable && d.configurable, name).toBe(true);
            expect(d.value.length, name).toBe(0);
            expect(d.value.name, name).toBe(name);
            expect("prototype" in d.value, name).toBe(false);
            expect(() => new d.value(), name).toThrow();
        }
        expect(proto.store).toBe(before.store);
    });

    it("does not install in an isolated world, outside the top frame, or without a secure context", () => {
        const a = makeRealm({ handshake: "silent" });
        a.realm.chrome = { runtime: { id: "abc" } };
        expect(inIsolatedWorld(a.realm)).toBe(true);
        expect(installWrapper(a.realm)).toBe(false);
        const b = makeRealm({ handshake: "silent" });
        b.realm.isSecureContext = false;
        expect(installWrapper(b.realm)).toBe(false);
        const c = makeRealm({ handshake: "silent" });
        c.realm.window.top = {};
        expect(installWrapper(c.realm)).toBe(false);
    });
});

describe("13.4 world self-check", () => {
    it("bails out in an isolated-world realm where browser.runtime.id exists (Firefox namespace)", () => {
        const { realm, proto } = makeRealm({ handshake: "silent" });
        realm.browser = { runtime: { id: "abc" } };
        const before = proto.create;
        expect(inIsolatedWorld(realm)).toBe(true);
        expect(installWrapper(realm)).toBe(false);
        expect(proto.create).toBe(before);
    });

    it("bails out when window.wrappedJSObject exists (Firefox content-script sandbox)", () => {
        const { realm, proto } = makeRealm({ handshake: "silent" });
        realm.window.wrappedJSObject = {};
        const before = proto.get;
        expect(inIsolatedWorld(realm)).toBe(true);
        expect(installWrapper(realm)).toBe(false);
        expect(proto.get).toBe(before);
    });

    it("does not treat a chrome object without a runtime id as an isolated world", () => {
        const { realm } = makeRealm({ handshake: "silent" });
        realm.chrome = { runtime: {} };
        expect(inIsolatedWorld(realm)).toBe(false);
    });
});

describe("fall-through", () => {
    it("with no bridge (no ack), the native create runs synchronously with the same receiver and arguments", () => {
        const { realm, nativeCalls, container, proto } = makeRealm({ handshake: "silent" });
        installWrapper(realm);
        const opts = challengeOpts();
        const result = proto.create.call(container, opts, "extra");
        expect(result).toBeInstanceOf(Promise);
        expect(nativeCalls).toHaveLength(1);
        expect(nativeCalls[0].self).toBe(container);
        expect(nativeCalls[0].args[0]).toBe(opts);
        expect(nativeCalls[0].args[1]).toBe("extra");
    });

    it("when the bridge does not answer ping, the call falls through to the native function", async () => {
        const { realm, nativeCalls, container, proto } = makeRealm({ handshake: "ack", pongs: false });
        installWrapper(realm);
        await tick();
        const result = await proto.get.call(container, getOpts());
        expect(result).toBe("native-get");
        expect(nativeCalls).toHaveLength(1);
    });

    it("a bridge decision of fallthrough calls the native function with the original arguments", async () => {
        const script: Script = {
            handshake: "ack",
            onBegin: (msg, reply) => {
                reply({ v: 1, tok: msg.tok, k: "decision", callId: msg.callId, d: "fallthrough" });
            }
        };
        const { realm, nativeCalls, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        const opts = getOpts();
        expect(await proto.get.call(container, opts)).toBe("native-get");
        expect(nativeCalls[0].args[0]).toBe(opts);
    });

    it("a page option the extractor cannot read (a fake buffer) falls through without a bridge round trip", async () => {
        const seen: string[] = [];
        const script: Script = { handshake: "ack", onBegin: () => seen.push("begin") };
        const { realm, nativeCalls, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        const bad = { publicKey: { challenge: { byteLength: 16 } } };
        proto.get.call(container, bad);
        expect(nativeCalls).toHaveLength(1);
        expect(seen).toHaveLength(0);
    });
});

describe("decisions", () => {
    it("a created decision resolves with a PublicKeyCredential whose shape matches 12.4", async () => {
        const rawId = bytes(...Array.from({ length: 32 }, (_, i) => i + 1));
        const id = base64urlEncode(rawId);
        const script: Script = {
            handshake: "ack",
            onBegin: (msg, reply) => {
                reply({ v: 1, tok: msg.tok, k: "decision", callId: msg.callId, d: "pending" });
                reply({
                    v: 1,
                    tok: msg.tok,
                    k: "decision",
                    callId: msg.callId,
                    d: "created",
                    id,
                    rawId: id,
                    clientDataJSON: base64urlEncode(bytes(1, 2, 3)),
                    attestationObject: base64urlEncode(bytes(4, 5, 6)),
                    transports: ["internal"],
                    publicKey: base64urlEncode(filled(91, 9)),
                    publicKeyAlgorithm: -7,
                    authenticatorData: base64urlEncode(filled(37, 8)),
                    credProps: { rk: true }
                });
            }
        };
        const { realm, nativeCalls, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        const cred: any = await proto.create.call(container, challengeOpts());
        expect(nativeCalls).toHaveLength(0);
        expect(cred).toBeInstanceOf(realm.PublicKeyCredential);
        expect(Object.keys(cred)).toEqual([]);
        expect(cred.id).toBe(id);
        expect(new Uint8Array(cred.rawId)).toEqual(rawId);
        expect(cred.type).toBe("public-key");
        expect(cred.authenticatorAttachment).toBe("platform");
        expect(cred.response).toBeInstanceOf(realm.AuthenticatorAttestationResponse);
        expect(cred.response.getTransports()).toEqual(["internal"]);
        expect(cred.response.getPublicKeyAlgorithm()).toBe(-7);
        expect(cred.getClientExtensionResults()).toEqual({ credProps: { rk: true } });
        expect(cred.response.clientDataJSON).toBe(cred.response.clientDataJSON);
        expect(Object.prototype.toString.call(cred)).toBe("[object PublicKeyCredential]");
    });

    it("the accessor descriptors match WebIDL and reject foreign receivers", async () => {
        const rawId = base64urlEncode(filled(32, 3));
        const script: Script = {
            handshake: "ack",
            onBegin: (msg, reply) => reply({
                v: 1, tok: msg.tok, k: "decision", callId: msg.callId, d: "created", id: rawId, rawId,
                clientDataJSON: base64urlEncode(bytes(1)), attestationObject: base64urlEncode(bytes(2)),
                transports: ["internal"], publicKey: base64urlEncode(filled(91)), publicKeyAlgorithm: -7,
                authenticatorData: base64urlEncode(filled(37)), credProps: null
            })
        };
        const { realm, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        const cred: any = await proto.create.call(container, challengeOpts());
        const credProto = Object.getPrototypeOf(cred);
        const d = Object.getOwnPropertyDescriptor(credProto, "id")!;
        expect(d.set).toBeUndefined();
        expect(d.enumerable && d.configurable).toBe(true);
        expect(() => d.get!.call({})).toThrow(TypeError);
        expect(Object.getOwnPropertyDescriptor(credProto, "getClientExtensionResults")!.writable).toBe(true);
        expect(cred.getClientExtensionResults()).toEqual({});
        const attProto = Object.getPrototypeOf(cred.response);
        expect(Object.getOwnPropertyDescriptor(attProto, "clientDataJSON")!.get).toBeTypeOf("function");
        expect(new Uint8Array(cred.response.attestationObject)).toEqual(bytes(2));
        expect(new Uint8Array(cred.response.getAuthenticatorData())).toEqual(filled(37));
    });

    it("a reject decision rejects with the fixed DOMException for its code", async () => {
        const script: Script = {
            handshake: "ack",
            onBegin: (msg, reply) => reply({ v: 1, tok: msg.tok, k: "decision", callId: msg.callId, d: "reject", code: "NotAllowedError" })
        };
        const { realm, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        await expect(proto.create.call(container, challengeOpts())).rejects.toMatchObject({ name: "NotAllowedError" });
    });

    it("an abort after the call began rejects with AbortError and tells the bridge", async () => {
        const aborts: any[] = [];
        const script: Script = {
            handshake: "ack",
            onBegin: (msg, reply) => reply({ v: 1, tok: msg.tok, k: "decision", callId: msg.callId, d: "pending" }),
            onAbort: msg => aborts.push(msg)
        };
        const { realm, nativeCalls, container, proto } = makeRealm(script);
        installWrapper(realm);
        await tick();
        const controller = new AbortController();
        const opts: any = { ...challengeOpts(), signal: controller.signal };
        const promise = proto.create.call(container, opts);
        await tick();
        controller.abort();
        await expect(promise).rejects.toMatchObject({ name: "AbortError" });
        await tick();
        expect(aborts).toHaveLength(1);
        expect(nativeCalls).toHaveLength(0);
    });

    it("an already aborted signal falls through to the native function", async () => {
        const { realm, nativeCalls, container, proto } = makeRealm({ handshake: "ack" });
        installWrapper(realm);
        await tick();
        const controller = new AbortController();
        controller.abort();
        proto.get.call(container, { publicKey: { challenge: filled(4) }, signal: controller.signal });
        expect(nativeCalls).toHaveLength(1);
    });
});
