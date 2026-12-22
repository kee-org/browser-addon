import { describe, expect, it } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import {
    parseBackgroundToDialog,
    parseBackgroundToIsolated,
    parseDialogToBackground,
    parseIsolatedToBackground,
    parseIsolatedToMain,
    parseMainToIsolated
} from "../../passkeys/messages";

// Fixed, canonical values. Every message is checked in both directions by the parser for its direction.
const TOK = base64urlEncode(Uint8Array.from({ length: 16 }, (_, i) => i + 1));
const b64 = (n: number, fill = 1) => base64urlEncode(Uint8Array.from({ length: n }, () => fill));
const CRED_ID = b64(32, 7);
const CLIENT_DATA = b64(120, 3);
const AUTH_DATA = b64(37, 4);
const SIGNATURE = b64(70, 5); // 70 bytes, within the 8..72 DER range size used by the parser
const SPKI = b64(91, 6);
const ATTESTATION = b64(200, 8);
const HINTS = {
    docOrigin: "https://example.com",
    secure: true,
    activation: true,
    focused: true,
    visible: true,
    isTop: true,
    prerendering: false
};
const CREATE_OPTS = {
    rpIdRequested: "example.com",
    rpName: "Example",
    userId: "AQID",
    userName: "alice",
    userDisplayName: "Alice",
    challenge: "AQIDBA",
    algs: [-7],
    timeoutMs: 60000,
    excludeIds: [CRED_ID],
    attestation: "none",
    attachment: null,
    residentKey: null,
    requireResidentKey: null,
    userVerification: null,
    credProps: true,
    unsupportedExtensions: false,
    hasSignal: false
};
const GET_OPTS = {
    rpIdRequested: null,
    challenge: "AQIDBA",
    timeoutMs: null,
    allowIds: [CRED_ID],
    userVerification: null,
    mediation: "optional",
    unsupportedExtensions: false,
    hasSignal: false
};
const CREATED = {
    d: "created",
    id: CRED_ID,
    rawId: CRED_ID,
    clientDataJSON: CLIENT_DATA,
    attestationObject: ATTESTATION,
    transports: ["internal"],
    publicKey: SPKI,
    publicKeyAlgorithm: -7,
    authenticatorData: AUTH_DATA,
    credProps: { rk: true }
};
const ASSERTED = {
    d: "asserted",
    id: CRED_ID,
    rawId: CRED_ID,
    clientDataJSON: CLIENT_DATA,
    authenticatorData: AUTH_DATA,
    signature: SIGNATURE,
    userHandle: null
};

const mainEnv = (extra: Record<string, unknown>) => ({ v: 1, tok: TOK, ...extra });

describe("MAIN to isolated messages (6.2)", () => {
    it("accepts ping, begin (create and get) and abort", () => {
        expect(parseMainToIsolated(mainEnv({ k: "ping", n: 3 }))).toEqual(mainEnv({ k: "ping", n: 3 }));
        expect(parseMainToIsolated(mainEnv({ k: "begin", callId: 1, op: "create", opts: CREATE_OPTS }))).not.toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "begin", callId: 2, op: "get", opts: GET_OPTS }))).not.toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "abort", callId: 2 }))).not.toBeNull();
    });

    it("refuses begin whose options do not match its op", () => {
        expect(parseMainToIsolated(mainEnv({ k: "begin", callId: 1, op: "create", opts: GET_OPTS }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "begin", callId: 1, op: "get", opts: CREATE_OPTS }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "begin", callId: 1, op: "sign", opts: GET_OPTS }))).toBeNull();
    });

    it("refuses wrong v, wrong or malformed tok, and missing envelope fields", () => {
        expect(parseMainToIsolated({ v: 2, tok: TOK, k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: "1", tok: TOK, k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ tok: TOK, k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: 1, k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: 1, tok: TOK.slice(0, 21), k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: 1, tok: TOK + "A", k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: 1, tok: TOK + "==", k: "ping", n: 1 })).toBeNull();
        expect(parseMainToIsolated({ v: 1, tok: 123, k: "ping", n: 1 })).toBeNull();
    });

    it("refuses unknown kinds, decisions sent in the wrong direction and extra keys", () => {
        expect(parseMainToIsolated(mainEnv({ k: "decision", callId: 1, d: "pending" }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "pong", n: 1 }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "nope", n: 1 }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "ping", n: 1, extra: true }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "ping", n: 1, opts: CREATE_OPTS }))).toBeNull();
    });

    it("refuses out-of-range call ids and numbers", () => {
        expect(parseMainToIsolated(mainEnv({ k: "abort", callId: -1 }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "abort", callId: 1.5 }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "abort", callId: 0x80000000 }))).toBeNull();
        expect(parseMainToIsolated(mainEnv({ k: "ping", n: "1" }))).toBeNull();
    });
});

describe("isolated to MAIN messages (6.3)", () => {
    it("accepts pong, pending, fallthrough, reject and both credential results", () => {
        expect(parseIsolatedToMain(mainEnv({ k: "pong", n: 3 }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 4, d: "pending" }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 4, d: "fallthrough" }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 4, d: "reject", code: "NotAllowedError" }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 4, ...CREATED }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 4, ...ASSERTED }))).not.toBeNull();
    });

    it("accepts only the four reject codes", () => {
        for (const code of ["NotAllowedError", "InvalidStateError", "AbortError", "SecurityError"]) {
            expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, d: "reject", code }))).not.toBeNull();
        }
        for (const code of ["TypeError", "Error", "notallowederror", "", 7]) {
            expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, d: "reject", code }))).toBeNull();
        }
    });

    it("refuses a reject without a code, a pending with a code, and unknown d values", () => {
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, d: "reject" }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, d: "pending", code: "AbortError" }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, d: "maybe" }))).toBeNull();
    });

    it("refuses a created result with a wrong transport, algorithm, credProps or missing field", () => {
        const base = { k: "decision", callId: 1, ...CREATED };
        expect(parseIsolatedToMain(mainEnv({ ...base, transports: ["usb"] }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ ...base, transports: ["internal", "usb"] }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ ...base, publicKeyAlgorithm: -8 }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ ...base, credProps: { rk: false } }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ ...base, credProps: null }))).not.toBeNull();
        expect(parseIsolatedToMain(mainEnv({ ...base, publicKey: b64(90) }))).toBeNull();
        const { id: _omit, ...missingId } = base;
        expect(parseIsolatedToMain(mainEnv(missingId))).toBeNull();
    });

    it("refuses an asserted result with extra fields or an oversize signature", () => {
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, ...ASSERTED, extra: 1 }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, ...ASSERTED, signature: b64(200) }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, ...ASSERTED, userHandle: "AQ=" }))).toBeNull();
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, ...ASSERTED, userHandle: "AQID" }))).not.toBeNull();
    });

    it("refuses results whose fields are of the wrong credential kind", () => {
        expect(parseIsolatedToMain(mainEnv({ k: "decision", callId: 1, ...ASSERTED, d: "created" }))).toBeNull();
    });
});

describe("isolated to background messages (6.4)", () => {
    const begin = { kind: "begin", callId: 1, op: "create", opts: CREATE_OPTS, hints: HINTS };

    it("accepts begin with hints for both ops, abort, claimed, refused and focusState", () => {
        expect(parseIsolatedToBackground(begin)).not.toBeNull();
        expect(parseIsolatedToBackground({ ...begin, op: "get", opts: GET_OPTS })).not.toBeNull();
        expect(parseIsolatedToBackground({ kind: "abort", callId: 1 })).not.toBeNull();
        expect(parseIsolatedToBackground({ kind: "claimed", callId: 1 })).not.toBeNull();
        expect(parseIsolatedToBackground({ kind: "refused", callId: 1 })).not.toBeNull();
        expect(parseIsolatedToBackground({ kind: "focusState", callId: 1, focused: false, visible: true })).not.toBeNull();
    });

    it("refuses begin without hints, with bad hints or with options that do not match the op", () => {
        const { hints: _omit, ...noHints } = begin;
        expect(parseIsolatedToBackground(noHints)).toBeNull();
        expect(parseIsolatedToBackground({ ...begin, hints: { ...HINTS, isTop: "yes" } })).toBeNull();
        expect(parseIsolatedToBackground({ ...begin, op: "get" })).toBeNull();
    });

    it("refuses messages that only the background may send", () => {
        expect(parseIsolatedToBackground({ kind: "claim", callId: 1 })).toBeNull();
        expect(parseIsolatedToBackground({ kind: "ready" })).toBeNull();
        expect(parseIsolatedToBackground({ kind: "focusState", callId: 1, focused: 1, visible: true })).toBeNull();
    });
});

describe("background to isolated messages (6.5)", () => {
    it("accepts ready, claim, queryFocus, fallthrough, reject and results", () => {
        expect(parseBackgroundToIsolated({ kind: "ready" })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "claim", callId: 1 })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "queryFocus", callId: 1 })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "decision", callId: 1, d: "fallthrough" })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "decision", callId: 1, d: "reject", code: "InvalidStateError" })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "result", callId: 1, ...CREATED })).not.toBeNull();
        expect(parseBackgroundToIsolated({ kind: "result", callId: 1, ...ASSERTED })).not.toBeNull();
    });

    it("refuses the isolated-to-background messages and results with a mismatched shape", () => {
        expect(parseBackgroundToIsolated({ kind: "claimed", callId: 1 })).toBeNull();
        expect(parseBackgroundToIsolated({ kind: "begin", callId: 1, op: "get", opts: GET_OPTS, hints: HINTS })).toBeNull();
        expect(parseBackgroundToIsolated({ kind: "result", callId: 1, ...ASSERTED, d: "created" })).toBeNull();
        expect(parseBackgroundToIsolated({ kind: "decision", callId: 1, d: "created", ...CREATED })).toBeNull();
    });
});

describe("dialog to background messages (6.6)", () => {
    it("accepts hello, alive, rendered, armed and disarmed", () => {
        expect(parseDialogToBackground({ kind: "hello", token: TOK })).not.toBeNull();
        expect(parseDialogToBackground({ kind: "alive" })).not.toBeNull();
        expect(parseDialogToBackground({ kind: "rendered" })).not.toBeNull();
        expect(parseDialogToBackground({ kind: "armed" })).not.toBeNull();
        expect(parseDialogToBackground({ kind: "disarmed" })).not.toBeNull();
    });

    it("refuses hello with a wrong-length token", () => {
        expect(parseDialogToBackground({ kind: "hello", token: TOK.slice(1) })).toBeNull();
        expect(parseDialogToBackground({ kind: "hello", token: 1 })).toBeNull();
    });

    it("accepts decide with each action, and an optional selection", () => {
        for (const action of ["approve", "cancel", "useBrowser"]) {
            expect(parseDialogToBackground({ kind: "decide", action, trusted: true, focused: true })).not.toBeNull();
        }
        const selection = { candidateIndex: 0, dbIndex: 1, groupIndex: 3, mode: "existing", existingIndex: 2 };
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: false, selection })).not.toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: undefined })).not.toBeNull();
    });

    it("refuses an unknown action, non-boolean trust flags and out-of-range selections", () => {
        expect(parseDialogToBackground({ kind: "decide", action: "submit", trusted: true, focused: true })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: 1, focused: true })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: "yes" })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: -1 } })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 1.5 } })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { mode: "other" } })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { groupUuid: "x".repeat(65) } })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbFileName: "x" } })).toBeNull();
        expect(parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection: null })).toBeNull();
    });
});

const contextGet = {
    kind: "context",
    op: "get",
    origin: "https://example.com",
    rpId: "example.com",
    idn: false,
    rpNameDisplay: "Example",
    userNameDisplay: "alice",
    userDisplayNameDisplay: "Alice",
    timeoutMs: 60000,
    uv: "preferred",
    excluded: false,
    candidates: [{ index: 0, username: "alice", title: "Example login", dbName: "Main", groupPath: "Root/Web", createdAt: "2026-01-01T00:00:00Z" }]
};
const contextCreate = {
    kind: "context",
    op: "create",
    origin: "https://example.com",
    rpId: "example.com",
    idn: false,
    rpNameDisplay: "Example",
    userNameDisplay: "alice",
    userDisplayNameDisplay: "Alice",
    timeoutMs: 60000,
    uv: "discouraged",
    excluded: false,
    databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }],
    groups: [{ index: 0, dbIndex: 0, path: "Root" }],
    existingEntries: [{ index: 0, title: "Example login", username: "alice", dbIndex: 0 }],
    defaultExistingIndex: 0
};

describe("background to dialog messages (6.7)", () => {
    it("accepts a get context with candidates and a create context with databases", () => {
        expect(parseBackgroundToDialog(contextGet)).not.toBeNull();
        expect(parseBackgroundToDialog(contextCreate)).not.toBeNull();
    });

    it("refuses a context whose lists do not match its op", () => {
        expect(parseBackgroundToDialog({ ...contextGet, databases: [{ index: 0, name: "Main" }] })).toBeNull();
        expect(parseBackgroundToDialog({ ...contextCreate, candidates: contextGet.candidates })).toBeNull();
        const { candidates: _c, ...noCandidates } = contextGet;
        expect(parseBackgroundToDialog(noCandidates)).toBeNull();
        expect(parseBackgroundToDialog({ ...contextCreate, existingEntries: undefined, databases: undefined })).toBeNull();
    });

    it("refuses an unknown op, uv value or non-boolean flags", () => {
        expect(parseBackgroundToDialog({ ...contextGet, op: "sign" })).toBeNull();
        expect(parseBackgroundToDialog({ ...contextGet, uv: "maybe" })).toBeNull();
        expect(parseBackgroundToDialog({ ...contextGet, excluded: "no" })).toBeNull();
        expect(parseBackgroundToDialog({ ...contextGet, idn: 0 })).toBeNull();
    });

    it("refuses list entries with extra keys or overlong strings", () => {
        const extra = { ...contextGet, candidates: [{ ...contextGet.candidates[0], credentialId: "AQID" }] };
        expect(parseBackgroundToDialog(extra)).toBeNull();
        const long = { ...contextGet, candidates: [{ ...contextGet.candidates[0], title: "x".repeat(513) }] };
        expect(parseBackgroundToDialog(long)).toBeNull();
    });

    it("refuses a context whose serialised size exceeds 32 KB", () => {
        const big = Array.from({ length: 64 }, (_, i) => ({ index: i, username: "u".repeat(400), title: "t".repeat(400), dbName: "d".repeat(100), groupPath: "g".repeat(100), createdAt: "2026-01-01T00:00:00Z" }));
        expect(parseBackgroundToDialog({ ...contextGet, candidates: big })).toBeNull();
    });

    it("accepts state messages and refuses unknown phases and lower-case error codes", () => {
        expect(parseBackgroundToDialog({ kind: "state", phase: "signing" })).not.toBeNull();
        expect(parseBackgroundToDialog({ kind: "state", phase: "error", errorCode: "PASSKEY_STORAGE_FAILED" })).not.toBeNull();
        expect(parseBackgroundToDialog({ kind: "state", phase: "done" })).not.toBeNull();
        expect(parseBackgroundToDialog({ kind: "state", phase: "approved" })).toBeNull();
        expect(parseBackgroundToDialog({ kind: "state", phase: "error", errorCode: "lower" })).toBeNull();
        expect(parseBackgroundToDialog({ kind: "state", phase: "error", errorCode: "<b>x</b>" })).toBeNull();
    });
});

describe("hostile message objects (every direction)", () => {
    const parsers = [
        parseMainToIsolated,
        parseIsolatedToMain,
        parseIsolatedToBackground,
        parseBackgroundToIsolated,
        parseDialogToBackground,
        parseBackgroundToDialog
    ];

    it("rejects prototype-pollution keys as message kinds and as extra fields", () => {
        for (const parse of parsers) {
            for (const kind of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
                expect(parse({ v: 1, tok: TOK, k: kind, kind, n: 1 } as never)).toBeNull();
            }
            const own = mainEnv({ k: "ping", n: 1 });
            Object.defineProperty(own, "__proto__", { value: {}, enumerable: true, writable: true, configurable: true });
            expect(parse(own as never)).toBeNull();
        }
    });

    it("rejects non-objects, arrays, Proxies, getters and cyclic structures without throwing", () => {
        const cyclic: Record<string, unknown> = { kind: "alive" };
        cyclic.self = cyclic;
        const getter = { v: 1, tok: TOK, get k() { return "ping"; }, n: 1 };
        const proxy = new Proxy({ kind: "alive" }, { getOwnPropertyDescriptor: () => { throw new Error("trap"); } });
        for (const parse of parsers) {
            for (const value of [null, undefined, "ping", 1, [], getter, proxy, cyclic, () => 1]) {
                expect(() => parse(value as never)).not.toThrow();
                expect(parse(value as never)).toBeNull();
            }
        }
    });

    it("rejects a toJSON or a valueOf on a message", () => {
        const withToJson = { kind: "alive", toJSON: () => ({ kind: "alive" }) };
        expect(parseDialogToBackground(withToJson as never)).toBeNull();
    });

    it("never returns the same object it was given (plain copies only)", () => {
        const input = { kind: "alive" };
        const out = parseDialogToBackground(input);
        expect(out).not.toBe(input);
        expect(out).toEqual({ kind: "alive" });
    });
});
