import { describe, expect, it } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { HS_TAG } from "../../passkeys/constants";
import { startBridge, type BridgeRealm } from "../../passkeys/bridge/bridge";
import { parseIsolatedToBackground, parseMainToIsolated } from "../../passkeys/messages";
import { bytes } from "./harness/mainRealm";

// F6 bridge tests: a signal from the MAIN script is checked against the shape of its kind and relayed to the
// background once the background is ready. Nothing is ever sent back to the page.
const TOK = base64urlEncode(bytes(...Array.from({ length: 16 }, (_, i) => i + 3)));
const ORIGIN = "https://example.com";
const CREDENTIAL = "AQIDBAUGBwgJCgsMDQ4PEA";

function fakePort() {
    const listeners: ((e: { data: unknown }) => void)[] = [];
    const sent: any[] = [];
    return {
        sent,
        port: {
            postMessage: (m: unknown) => sent.push(m),
            addEventListener: (_t: string, fn: (e: { data: unknown }) => void) => listeners.push(fn),
            start: () => undefined,
            deliver: (data: unknown) => listeners.forEach(fn => fn({ data }))
        }
    };
}

function setup() {
    let handshake: ((e: any) => void) | null = null;
    const page = fakePort();
    const bg = fakePort();
    let bgDeliver: (m: unknown) => void = () => undefined;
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
                id: "ext",
                connect: () => ({
                    postMessage: (m: unknown) => bg.port.postMessage(m),
                    onMessage: { addListener: (fn: any) => (bgDeliver = fn) },
                    onDisconnect: { addListener: () => undefined }
                })
            } as any
        },
        setTimeout: () => 0
    };
    startBridge(realm);
    handshake!({ source: window, origin: ORIGIN, data: { $: HS_TAG, v: 1, tok: TOK }, ports: [page.port], stopImmediatePropagation: () => undefined });
    return { page, bg, toBg: (m: unknown) => bgDeliver(m) };
}

const signal = (fields: Record<string, unknown>) => ({ v: 1, tok: TOK, k: "signal", ...fields });

describe("signal relay (F6)", () => {
    it("relays a valid signal to the background once it is ready, and sends nothing back to the page", () => {
        const s = setup();
        s.toBg({ kind: "ready" });
        s.page.port.deliver(signal({ s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL }));
        expect(s.bg.sent).toEqual([{ kind: "signal", s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL }]);
        expect(s.page.sent.filter(m => m.k !== "ack")).toHaveLength(0);
    });

    it("drops a signal before the background is ready", () => {
        const s = setup();
        s.page.port.deliver(signal({ s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL }));
        expect(s.bg.sent).toHaveLength(0);
    });

    it("drops a signal that does not match its kind, or breaks the encoding or size limits", () => {
        const s = setup();
        s.toBg({ kind: "ready" });
        const bad = [
            { s: "unknownCredential", rpId: "example.com" },
            { s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL, userId: "AQ" },
            { s: "unknownCredential", rpId: "example.com", credentialId: "not+base64" },
            { s: "unknownCredential", rpId: "example.com", credentialId: "A".repeat(1400) },
            { s: "allAcceptedCredentials", rpId: "example.com", userId: "AQ" },
            { s: "allAcceptedCredentials", rpId: "example.com", userId: "AQ", acceptedCredentialIds: new Array(257).fill(CREDENTIAL) },
            { s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "" },
            { s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "x".repeat(257) },
            { s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "alice", displayName: 7 },
            { s: "removed", rpId: "example.com" }
        ];
        for (const fields of bad) s.page.port.deliver(signal(fields));
        expect(s.bg.sent).toHaveLength(0);
    });

    it("relays user details with and without a display name", () => {
        const s = setup();
        s.toBg({ kind: "ready" });
        s.page.port.deliver(signal({ s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "alice" }));
        s.page.port.deliver(signal({ s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "alice", displayName: "Alice" }));
        expect(s.bg.sent).toEqual([
            { kind: "signal", s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "alice" },
            { kind: "signal", s: "currentUserDetails", rpId: "example.com", userId: "AQ", name: "alice", displayName: "Alice" }
        ]);
    });
});

describe("signal message formats (F6)", () => {
    it("the MAIN message parses per kind and refuses members that do not belong to the kind", () => {
        expect(parseMainToIsolated(signal({ s: "allAcceptedCredentials", rpId: "example.com", userId: "AQ", acceptedCredentialIds: [] }))).toMatchObject({
            k: "signal",
            s: "allAcceptedCredentials",
            acceptedCredentialIds: []
        });
        expect(parseMainToIsolated(signal({ s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL, displayName: "x" }))).toBeNull();
        expect(parseMainToIsolated(signal({ s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL, extra: 1 }))).toBeNull();
    });

    it("the bridge-to-background message parses with its kind tag", () => {
        expect(parseIsolatedToBackground({ kind: "signal", s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL })).toEqual({
            kind: "signal",
            s: "unknownCredential",
            rpId: "example.com",
            credentialId: CREDENTIAL
        });
        expect(parseIsolatedToBackground({ kind: "signal", s: "unknownCredential", rpId: "example.com" })).toBeNull();
    });
});
