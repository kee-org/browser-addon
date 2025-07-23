// Test harness for the background passkey manager: fake browser ports, a manual timer scheduler,
// fake windows/storage/RPC, and builders for valid server replies. Used by the background tests only.

import { vi } from "vitest";
import { createHash } from "node:crypto";
import { base64urlEncode } from "../../../passkeys/base64url";
import { buildAttestationObject, buildAuthenticatorData } from "../../../passkeys/authData";
import { encodeEs256CoseKey } from "../../../passkeys/cose";
import { PasskeyManager, type PasskeyEnv } from "../../../background/passkeys/PasskeyManager";

export const EXT_ID = "keeextensionid";
export const DIALOG_URL = `chrome-extension://${EXT_ID}/dist/dialogs/passkeyConsent.html`;
export const PAGE_ORIGIN = "https://login.example.com";
export const RP_ID = "login.example.com";

export const enc = (bytes: Uint8Array) => base64urlEncode(bytes);
export const bytesOf = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
export const sha256 = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice()));

// Lets pending promise continuations run. WebCrypto digests finish on a thread pool, so wait on real
// timers rather than immediates (the first digest in a process can take a few milliseconds).
export async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 2));
}

// ---- ports -------------------------------------------------------------------------------------

export interface FakePort {
    sender: Record<string, unknown>;
    posted: any[];
    postMessage(message: unknown): void;
    onMessage: { addListener(fn: (m: unknown) => void): void };
    onDisconnect: { addListener(fn: () => void): void };
    emit(message: unknown): void;
    disconnect(): void;
}

export function fakePort(sender: Record<string, unknown>): FakePort {
    const messageListeners: Array<(m: unknown) => void> = [];
    const disconnectListeners: Array<() => void> = [];
    return {
        sender,
        posted: [],
        postMessage(message: unknown) {
            this.posted.push(message);
        },
        onMessage: { addListener: fn => void messageListeners.push(fn) },
        onDisconnect: { addListener: fn => void disconnectListeners.push(fn) },
        emit(message: unknown) {
            for (const fn of messageListeners) fn(message);
        },
        disconnect() {
            for (const fn of disconnectListeners) fn();
        }
    };
}

export function bridgeSender(tabId = 7, windowId = 3, url = `${PAGE_ORIGIN}/register`) {
    return { id: EXT_ID, url, frameId: 0, documentId: "doc-1", documentLifecycle: "active", tab: { id: tabId, windowId, active: true } };
}

export function dialogSender(windowId: number, url = `${DIALOG_URL}#t=x`) {
    return { id: EXT_ID, url, frameId: 0, tab: { id: 99, windowId } };
}

export const goodHints = (overrides: Record<string, unknown> = {}) => ({
    docOrigin: PAGE_ORIGIN,
    secure: true,
    activation: true,
    focused: true,
    visible: true,
    isTop: true,
    prerendering: false,
    ...overrides
});

// A create call with every option the schema requires. Override fields per test.
export function createOpts(overrides: Record<string, unknown> = {}) {
    return {
        rpIdRequested: null,
        rpName: "Example Login",
        userId: enc(bytesOf(8, 5)),
        userName: "alice@example.com",
        userDisplayName: "Alice",
        challenge: enc(bytesOf(32, 9)),
        algs: [-7],
        timeoutMs: null,
        excludeIds: [],
        attestation: null,
        attachment: null,
        residentKey: null,
        requireResidentKey: null,
        userVerification: null,
        credProps: true,
        unsupportedExtensions: false,
        hasSignal: false,
        ...overrides
    };
}

export function getOpts(overrides: Record<string, unknown> = {}) {
    return {
        rpIdRequested: null,
        challenge: enc(bytesOf(32, 7)),
        timeoutMs: null,
        allowIds: [] as string[],
        userVerification: null,
        mediation: null,
        unsupportedExtensions: false,
        hasSignal: false,
        ...overrides
    };
}

// ---- public suffix list: a tiny fake with the two calls the manager uses ---------------------------

const SUFFIXES = ["com", "net", "co.uk", "github.io"];

export const fakePsl = {
    getPublicSuffix(host: string): string | null {
        const found = SUFFIXES.filter(s => host === s || host.endsWith("." + s)).sort((a, b) => b.length - a.length);
        return found[0] ?? null;
    },
    getDomain(host: string): string | null {
        const suffix = fakePsl.getPublicSuffix(host);
        if (!suffix || host === suffix) return null;
        const head = host.slice(0, host.length - suffix.length - 1);
        const label = head.split(".").pop();
        return label ? `${label}.${suffix}` : null;
    }
};

// ---- manual timers --------------------------------------------------------------------------------

export interface Timer {
    ms: number;
    run: () => void;
    live: boolean;
}

// Builds the manager and everything it touches. Tests drive it through the fake ports and fire timers
// explicitly with fireTimers(ms).
export function buildHarness(overrides: Partial<PasskeyEnv> & { rpc?: (method: string, params: any) => any } = {}) {
    const timers: Timer[] = [];
    const storageData: Record<string, unknown> = {};
    const windowsCreated: Array<{ id: number; url: string }> = [];
    const windowsRemoved: number[] = [];
    const windowsUpdated: Array<{ id: number; info: unknown }> = [];
    const tabsUpdated: Array<{ id: number; info: unknown }> = [];
    const rpcCalls: Array<{ session: unknown; method: string; params: any }> = [];
    const notified: string[] = [];
    const logs: string[] = [];
    let nextWindow = 100;
    const sessionA = { name: "sessionA", features: () => ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"] };
    const sessionB = { name: "sessionB", features: () => ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"] };
    let clock = 1_000_000;

    const rpcSend = vi.fn(async (session: any, method: string, params: any[]) => {
        rpcCalls.push({ session, method, params: params[0] });
        const result = overrides.rpc ? overrides.rpc(method, params[0]) : defaultRpc(method, params[0]);
        return [{ resultWrapper: result }];
    });

    const env: PasskeyEnv = {
        runtimeId: EXT_ID,
        dialogUrl: DIALOG_URL,
        now: () => clock,
        random: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
        digest: sha256,
        schedule: (ms: number, run: () => void) => {
            const timer: Timer = { ms, run, live: true };
            timers.push(timer);
            return () => {
                timer.live = false;
            };
        },
        psl: fakePsl,
        windows: {
            create: async (info: { url: string }) => {
                const id = nextWindow++;
                windowsCreated.push({ id, url: info.url });
                return { id };
            },
            remove: async (id: number) => {
                windowsRemoved.push(id);
            },
            update: async (id: number, info: unknown) => {
                windowsUpdated.push({ id, info });
            }
        },
        tabs: {
            update: async (id: number, info: unknown) => {
                tabsUpdated.push({ id, info });
            }
        },
        storage: {
            get: async (key: string) => ({ [key]: storageData[key] }),
            set: async (items: Record<string, unknown>) => {
                Object.assign(storageData, JSON.parse(JSON.stringify(items)));
            }
        },
        sessions: () => [sessionA],
        rpcSend,
        appReady: () => true,
        settings: () => ({ enabled: true, mruGroup: {}, siteDisabled: () => false }),
        notifyPossibleSave: (rpId: string) => notified.push(rpId),
        log: (_level, message) => logs.push(message),
        ...overrides
    } as PasskeyEnv;

    const manager = new PasskeyManager(env);
    return {
        manager,
        env,
        timers,
        storageData,
        windowsCreated,
        windowsRemoved,
        windowsUpdated,
        tabsUpdated,
        rpcCalls,
        notified,
        logs,
        sessionA,
        sessionB,
        advance(ms: number) {
            clock += ms;
        },
        fire(ms: number) {
            const due = timers.filter(t => t.live && t.ms === ms);
            for (const t of due) {
                t.live = false;
                t.run();
            }
            return due.length;
        }
    };
}

// Default server behaviour for the happy path. The create reply is built for the RP ID of the call.
function defaultRpc(method: string, params: any): { result?: unknown; error?: { message: string } } {
    if (method === "FindPasskeys") {
        return { result: { passkeys: [], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true }] } };
    }
    if (method === "CreatePasskey") {
        return { result: createReply(params.rpId, bytesOf(32, 42)) };
    }
    return { error: { message: "PASSKEY_NOT_FOUND" } };
}

export function createReply(rpId: string, credentialId: Uint8Array, flags = 0x59, signCount = 0, aaguid: Uint8Array = bytesOf(16, 0)) {
    const coseKey = encodeEs256CoseKey(bytesOf(32, 3), bytesOf(32, 4)) as Uint8Array;
    const authData = buildAuthenticatorData({
        rpIdHash: rpIdHashSync(rpId),
        flagsByte: flags,
        signCount,
        attested: { aaguid, credentialId, coseKey }
    }) as Uint8Array;
    return {
        credentialId: enc(credentialId),
        attestationObject: enc(buildAttestationObject(authData)),
        entryUuid: "11111111111111111111111111111111",
        dbFileName: "/db/a.kdbx"
    };
}

// The RP ID hash in these fixtures must match what the background computes, so use the same digest.
// A fixed table of known hashes avoids async work inside the synchronous reply builders.
export function rpIdHashSync(rpId: string): Uint8Array {
    return new Uint8Array(createHash("sha256").update(rpId, "utf8").digest());
}

export function assertionReply(rpId: string, credentialId: Uint8Array, flagsByte = 0x01, signCount = 0) {
    const counter = Uint8Array.of(signCount >>> 24, (signCount >>> 16) & 0xff, (signCount >>> 8) & 0xff, signCount & 0xff);
    const authData = new Uint8Array([...rpIdHashSync(rpId), flagsByte, ...counter]);
    return {
        credentialId: enc(credentialId),
        authenticatorData: enc(authData),
        signature: enc(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01)),
        userHandle: null
    };
}

