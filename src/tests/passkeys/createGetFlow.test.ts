import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    assertionReply,
    bridgeSender,
    buildHarness,
    createOpts,
    dialogSender,
    enc,
    bytesOf,
    fakePort,
    getOpts,
    goodHints,
    PAGE_ORIGIN,
    RP_ID,
    settle,
    type FakePort
} from "./harness/backgroundHarness";
import { base64urlDecode } from "../../passkeys/base64url";

// Shared steps. Each is a real message path through PasskeyManager, not a shortcut.

async function begin(h: ReturnType<typeof buildHarness>, bridge: FakePort, op: "create" | "get", opts: unknown, hints = goodHints(), callId = 1) {
    bridge.emit({ kind: "begin", callId, op, opts, hints });
    await settle();
}

// Claims the call and opens the consent window; returns the dialog port after its hello.
async function openConsent(h: ReturnType<typeof buildHarness>, bridge: FakePort, callId = 1) {
    bridge.emit({ kind: "claimed", callId });
    await settle();
    const win = h.windowsCreated[h.windowsCreated.length - 1];
    const token = win.url.split("#t=")[1];
    const dialog = fakePort(dialogSender(win.id, win.url));
    h.manager.onDialogPort(dialog);
    dialog.emit({ kind: "hello", token });
    await settle();
    return { dialog, win };
}

// Arms the dialog and approves with the given selection, honouring the 750 ms rule.
async function arm(h: ReturnType<typeof buildHarness>, dialog: FakePort) {
    dialog.emit({ kind: "rendered" });
    dialog.emit({ kind: "armed" });
    h.advance(800);
}

const decisions = (port: FakePort) => port.posted.filter(m => m.kind === "decision");
// The last message of a kind: a dialog can receive several `state` messages (signing, then error).
const findKind = (port: FakePort, kind: string) => port.posted.filter(m => m.kind === kind).at(-1);

function passkeyInfo(credentialId: Uint8Array, dbFileName = "/db/a.kdbx", rpId = RP_ID) {
    return {
        entryUuid: "22222222222222222222222222222222",
        dbFileName,
        dbName: "A",
        groupPath: "Root",
        title: "Example",
        username: "alice",
        credentialId: enc(credentialId),
        rpId,
        createdAt: null,
        lastUsedAt: null,
        backupEligible: true,
        alg: -7
    };
}

describe("create: happy path", () => {
    it("SI-3/SI-4/SI-5: findPasskeys, claim, consent, approval, CreatePasskey with the exact payload, then the result", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        const opts = createOpts();
        await begin(h, bridge, "create", opts);
        expect(findKind(bridge, "claim")).toEqual({ kind: "claim", callId: 1 });
        const { dialog } = await openConsent(h, bridge);
        expect(findKind(dialog, "context")).toMatchObject({ op: "create", rpId: RP_ID, origin: PAGE_ORIGIN, excluded: false });
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();

        const create = h.rpcCalls.find(c => c.method === "CreatePasskey");
        expect(create).toBeDefined();
        expect(create.params.clientDataJson).toBe(`{"type":"webauthn.create","challenge":"${opts.challenge}","origin":"${PAGE_ORIGIN}","crossOrigin":false}`);
        expect(create.params).toMatchObject({
            dbFileName: "/db/a.kdbx",
            parentGroupUuid: null,
            existingEntryUuid: null,
            rpId: RP_ID,
            origin: PAGE_ORIGIN,
            challenge: opts.challenge,
            uv: "preferred",
            excludeCredentialIds: []
        });
        expect(create.params.requestId).toHaveLength(22);

        const result = findKind(bridge, "result");
        expect(result).toMatchObject({ kind: "result", callId: 1, d: "created", transports: ["internal"], publicKeyAlgorithm: -7, credProps: { rk: true } });
        expect(result.id).toBe(result.rawId);
        expect(h.windowsRemoved).toContain(h.windowsCreated[0].id);
    });

    it("9.2 / F2: a group uuid from the dialog is refused, and the MRU group is the default when no group is chosen", async () => {
        const h = buildHarness({
            settings: () => ({ enabled: true, autoUpgrade: false, mruGroup: { "/db/a.kdbx": "mru-group-uuid" }, siteDisabled: () => false }),
            groupsFor: () => [
                { uuid: "root-uuid", path: "Root" },
                { uuid: "mru-group-uuid", path: "Root / Work" }
            ]
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0, groupUuid: "attacker-group" } });
        await settle();
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(0);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(h.rpcCalls.find(c => c.method === "CreatePasskey").params.parentGroupUuid).toBe("mru-group-uuid");
    });

    it("SI-19/F-10: the create call goes to the session object that listed the database", async () => {
        const h = buildHarness({
            sessions: () => [],
            rpcSend: undefined
        });
        // Two sessions both list a database with the same file name; the second one must receive the create.
        const sessionA = { features: () => ["KPRPC_FEATURE_PASSKEYS"], name: "A" };
        const sessionB = { features: () => ["KPRPC_FEATURE_PASSKEYS"], name: "B" };
        const rpcCalls: Array<{ session: unknown; method: string }> = [];
        const env = (h.env as any);
        env.sessions = () => [sessionA, sessionB];
        env.rpcSend = async (session: unknown, method: string, params: any[]) => {
            rpcCalls.push({ session, method });
            if (method === "FindPasskeys") {
                const db = { dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true };
                return [{ resultWrapper: { result: { passkeys: [], databases: [db] } } }];
            }
            const { createReply } = await import("./harness/backgroundHarness");
            return [{ resultWrapper: { result: createReply(params[0].rpId, bytesOf(32, 42)) } }];
        };
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 1 } });
        await settle();
        expect(rpcCalls.find(c => c.method === "CreatePasskey").session).toBe(sessionB);
    });
});

describe("create: consent and rejection", () => {
    it("SI-6/SI-7 (F-01): an approval before 750 ms of arming is ignored and nothing is signed", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        dialog.emit({ kind: "rendered" });
        dialog.emit({ kind: "armed" });
        h.advance(749);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(h.rpcCalls.some(c => c.method === "CreatePasskey")).toBe(false);
    });

    it("SI-7: an untrusted approval is ignored; a later trusted one still works", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: false, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(h.rpcCalls.some(c => c.method === "CreatePasskey")).toBe(false);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);
    });

    it("SI-6 / SI-24: a second approval for the same request is dropped (one signing call)", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        const approve = { kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } };
        dialog.emit(approve);
        dialog.emit(approve);
        await settle();
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);
    });

    it("9.2: Cancel rejects NotAllowedError and no CreatePasskey is sent", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
        expect(h.rpcCalls.some(c => c.method === "CreatePasskey")).toBe(false);
        expect(h.windowsRemoved).toHaveLength(1);
    });

    it("F-06 / 9.2: an excluded credential shows the dialog and approval rejects InvalidStateError", async () => {
        const h = buildHarness({
            rpc: undefined,
            rpcSend: async (_s: unknown, method: string) => {
                if (method === "FindPasskeys") {
                    return [{ resultWrapper: { result: { passkeys: [passkeyInfo(bytesOf(32, 42))], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true }] } } }];
                }
                throw new Error("must not be called");
            }
        } as any);
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts({ excludeIds: [enc(bytesOf(32, 42))] }));
        const { dialog } = await openConsent(h, bridge);
        expect(findKind(dialog, "context")).toMatchObject({ excluded: true });
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "InvalidStateError" });
    });

    it("9.2: no database that can create, and nothing excluded, falls through before any window", async () => {
        const h = buildHarness({
            rpcSend: async () => [{ resultWrapper: { result: { passkeys: [], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: false }] } } }]
        } as any);
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("9.2: a server error after approval shows the error state; Cancel then rejects NotAllowedError", async () => {
        const h = buildHarness({
            rpc: (method: string) =>
                method === "FindPasskeys"
                    ? { result: { passkeys: [], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true }] } }
                    : { error: { message: "PASSKEY_STORAGE_FAILED: could not save" } }
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_STORAGE_FAILED" });
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(decisions(bridge).at(-1)).toMatchObject({ d: "reject", code: "NotAllowedError" });
    });

    it("9.2: a result that fails verification is an error after approval, never released to the page", async () => {
        const h = buildHarness({
            rpc: (method: string) =>
                method === "FindPasskeys"
                    ? { result: { passkeys: [], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true }] } }
                    : { result: { credentialId: enc(bytesOf(32, 42)), attestationObject: enc(bytesOf(8, 1)), entryUuid: "x", dbFileName: "/db/a.kdbx" } }
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        expect(findKind(bridge, "result")).toBeUndefined();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_INTERNAL" });
    });

    it("9.2: signing that takes longer than 30 s shows the error state", async () => {
        const h = buildHarness({
            rpcSend: async (_s: unknown, method: string) =>
                method === "FindPasskeys"
                    ? [{ resultWrapper: { result: { passkeys: [], databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true }] } } }]
                    : new Promise(() => undefined)
        } as any);
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } });
        await settle();
        h.fire(30000);
        await settle();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_INTERNAL" });
    });
});

describe("get: candidates and assertion", () => {
    it("SI-3/SI-5/F-14: the user picks a candidate; GetPasskeyAssertion gets the candidate's exact fields; the asserted result is delivered", async () => {
        const credId = bytesOf(32, 42);
        const h = buildHarness({
            rpc: (method: string, params: any) =>
                method === "FindPasskeys"
                    ? { result: { passkeys: [passkeyInfo(credId)], databases: [] } }
                    : method === "GetPasskeyAssertion"
                      ? { result: assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson) }
                      : { error: { message: "PASSKEY_INTERNAL" } }
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        const opts = getOpts({ allowIds: [] });
        await begin(h, bridge, "get", opts);
        const { dialog } = await openConsent(h, bridge);
        expect(findKind(dialog, "context")).toMatchObject({ op: "get" });
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 0 } });
        await settle();
        const assert = h.rpcCalls.find(c => c.method === "GetPasskeyAssertion");
        expect(assert.params).toMatchObject({ dbFileName: "/db/a.kdbx", entryUuid: "22222222222222222222222222222222", credentialId: enc(credId), rpId: RP_ID, includeUserHandle: true, uv: "preferred" });
        expect(assert.params.clientDataJson).toBe(`{"type":"webauthn.get","challenge":"${opts.challenge}","origin":"${PAGE_ORIGIN}","crossOrigin":false}`);
        expect(findKind(bridge, "result")).toMatchObject({ kind: "result", d: "asserted", id: enc(credId), rawId: enc(credId) });
    });

    it("9.2: no matching passkey falls through before any window", async () => {
        const h = buildHarness({ rpc: () => ({ result: { passkeys: [], databases: [] } }) });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "get", getOpts());
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("9.2: an allowCredentials list that matches nothing Kee holds falls through", async () => {
        const h = buildHarness({ rpc: () => ({ result: { passkeys: [passkeyInfo(bytesOf(32, 42))], databases: [] } }) });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "get", getOpts({ allowIds: [enc(bytesOf(32, 99))] }));
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });

    it("F-11: PASSKEY_RPID_INVALID from FindPasskeys falls through before any window", async () => {
        const h = buildHarness({ rpc: () => ({ error: { message: "PASSKEY_RPID_INVALID: no" } }) });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "get", getOpts());
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });
});

describe("SI-20 / 9.2: fall-through before any window is shown", () => {
    const cases: Array<[string, () => { op: "create" | "get"; opts: unknown; hints?: unknown; setup?: (h: any) => void; origin?: string }]> = [
        ["-7 not offered", () => ({ op: "create", opts: createOpts({ algs: [-257] }) })],
        ["an empty algs list", () => ({ op: "create", opts: createOpts({ algs: [] }) })],
        ["attestation direct", () => ({ op: "create", opts: createOpts({ attestation: "direct" }) })],
        ["attestation enterprise", () => ({ op: "create", opts: createOpts({ attestation: "enterprise" }) })],
        ["attachment cross-platform", () => ({ op: "create", opts: createOpts({ attachment: "cross-platform" }) })],
        ["create userVerification required (F-15)", () => ({ op: "create", opts: createOpts({ userVerification: "required" }) })],
        ["get userVerification required (F-15)", () => ({ op: "get", opts: getOpts({ userVerification: "required" }) })],
        ["a functional extension", () => ({ op: "create", opts: createOpts({ unsupportedExtensions: true }) })],
        ["get mediation silent", () => ({ op: "get", opts: getOpts({ mediation: "silent" }) })],
        ["rp.id that is a public suffix", () => ({ op: "create", opts: createOpts({ rpIdRequested: "com" }) })],
        ["rp.id that is not a suffix of the origin", () => ({ op: "create", opts: createOpts({ rpIdRequested: "other.org" }) })],
        ["insecure origin", () => ({ op: "create", opts: createOpts(), origin: "http://insecure.example.com", hints: goodHints({ docOrigin: "http://insecure.example.com" }) })],
        ["hints disagree with the browser origin", () => ({ op: "create", opts: createOpts(), hints: goodHints({ docOrigin: "https://evil.example.com" }) })],
        ["a prerendering document", () => ({ op: "create", opts: createOpts(), hints: goodHints({ prerendering: true }) })],
        ["an unfocused document", () => ({ op: "create", opts: createOpts(), hints: goodHints({ focused: false }) })],
        ["create without user activation", () => ({ op: "create", opts: createOpts(), hints: goodHints({ activation: false }) })],
        ["the setting is off", () => ({ op: "create", opts: createOpts(), setup: h => (h.env.settings = () => ({ enabled: false, mruGroup: {}, siteDisabled: () => false })) })],
        ["the site opted out", () => ({ op: "create", opts: createOpts(), setup: h => (h.env.settings = () => ({ enabled: true, mruGroup: {}, siteDisabled: () => true })) })],
        ["no connected database", () => ({ op: "create", opts: createOpts(), setup: h => (h.env.appReady = () => false) })],
        ["no passkey-capable session", () => ({ op: "create", opts: createOpts(), setup: h => (h.env.sessions = () => []) })]
    ];

    for (const [name, make] of cases) {
        it(`falls through, with no claim and no window: ${name}`, async () => {
            const c = make();
            const h = buildHarness();
            if (c.setup) c.setup(h);
            const bridge = fakePort(bridgeSender(7, 3, c.origin ? `${c.origin}/x` : undefined));
            h.manager.onBridgePort(bridge);
            await begin(h, bridge, c.op, c.opts, (c.hints ?? goodHints()) as any);
            expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
            expect(bridge.posted.some(m => m.kind === "claim")).toBe(false);
            expect(h.windowsCreated).toHaveLength(0);
        });
    }
});

describe("SI-2, SI-3, SI-11: validation at every boundary", () => {
    it("SI-2: an RP ID that is not valid for the origin is refused in the background before any server call", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts({ rpIdRequested: "com" }));
        expect(h.rpcCalls).toHaveLength(0);
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
    });

    it("SI-3: a repeated begin for a call that is already running changes nothing (the first context stands)", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        await begin(h, bridge, "create", createOpts({ challenge: enc(bytesOf(32, 77)) }));
        expect(h.rpcCalls.filter(c => c.method === "FindPasskeys")).toHaveLength(1);
        expect(bridge.posted.filter(m => m.kind === "claim")).toHaveLength(1);
    });

    it("SI-11: a bridge message with an unknown key is refused as a whole (nothing starts)", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints(), extra: true });
        await settle();
        expect(h.rpcCalls).toHaveLength(0);
        expect(bridge.posted.filter(m => m.kind !== "ready")).toHaveLength(0);
    });

    it("SI-11: a malformed server reply is treated as an error, before any window", async () => {
        const h = buildHarness({ rpc: () => ({ result: { passkeys: "nope", databases: [] } }) });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "get", getOpts());
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });
});

describe("bridge claim protocol (9.6, F-05)", () => {
    it("F-05: a slow lookup past the 2500 ms budget falls through with no window", async () => {
        const h = buildHarness({ rpcSend: (async () => new Promise(() => undefined)) as any });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        h.fire(2500);
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("F-05: a refused claim means no window, and the background adds nothing to the bridge", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        bridge.emit({ kind: "refused", callId: 1 });
        await settle();
        expect(h.windowsCreated).toHaveLength(0);
        expect(decisions(bridge)).toHaveLength(0);
    });

    it("F-05: a claim that is answered after the wait ended is answered with a reject (the bridge already committed)", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        h.fire(300);
        await settle();
        expect(h.windowsCreated).toHaveLength(0);
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("F-05: a dialog is never created before the bridge has answered claimed", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        await settle();
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("SI-22: a second call in a tab with an active request is claimed and rejected NotAllowedError", async () => {
        const h = buildHarness();
        const first = fakePort(bridgeSender());
        h.manager.onBridgePort(first);
        await begin(h, first, "create", createOpts());
        const second = fakePort(bridgeSender());
        h.manager.onBridgePort(second);
        await begin(h, second, "create", createOpts(), goodHints(), 1);
        expect(second.posted.some(m => m.kind === "claim")).toBe(true);
        second.emit({ kind: "claimed", callId: 1 });
        await settle();
        expect(decisions(second).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
    });

    it("F-01 / SI-8: while one consent window is open, a request from another tab falls through", async () => {
        const h = buildHarness();
        const first = fakePort(bridgeSender(7, 3));
        h.manager.onBridgePort(first);
        await begin(h, first, "create", createOpts());
        await openConsent(h, first);
        const other = fakePort(bridgeSender(8, 4));
        h.manager.onBridgePort(other);
        await begin(h, other, "create", createOpts());
        expect(decisions(other).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(1);
    });
});

describe("consent window binding (SI-7, SI-8, F-01)", () => {
    it("F-01: a hello from a window other than the request's window is ignored", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        const win = h.windowsCreated[0];
        const token = win.url.split("#t=")[1];
        const impostor = fakePort(dialogSender(999, win.url));
        h.manager.onDialogPort(impostor);
        impostor.emit({ kind: "hello", token });
        await settle();
        expect(impostor.posted).toHaveLength(0);
    });

    it("F-01: a page URL other than the consent page (dist/popup) is ignored", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        const win = h.windowsCreated[0];
        const token = win.url.split("#t=")[1];
        const impostor = fakePort(dialogSender(win.id, `chrome-extension://keeextensionid/dist/popup/index.html#t=${token}`));
        h.manager.onDialogPort(impostor);
        impostor.emit({ kind: "hello", token });
        await settle();
        expect(impostor.posted).toHaveLength(0);
    });

    it("SI-7: a token cannot be presented twice; the second port gets nothing", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { win, dialog } = await openConsent(h, bridge);
        const again = fakePort(dialogSender(win.id, win.url));
        h.manager.onDialogPort(again);
        again.emit({ kind: "hello", token: win.url.split("#t=")[1] });
        await settle();
        expect(again.posted).toHaveLength(0);
        expect(findKind(dialog, "context")).toBeDefined();
    });

    it("SI-8: the user closing the consent window rejects NotAllowedError", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { win } = await openConsent(h, bridge);
        h.manager.onWindowRemoved(win.id);
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
    });

    it("SI-8: the dialog port disconnecting rejects NotAllowedError", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { dialog } = await openConsent(h, bridge);
        dialog.disconnect();
        await settle();
        expect(decisions(bridge).at(-1)).toMatchObject({ d: "reject", code: "NotAllowedError" });
    });

    it("SI-8: the originating bridge disconnecting closes the window and sends nothing further", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        const { win, dialog } = await openConsent(h, bridge);
        bridge.disconnect();
        await settle();
        expect(h.windowsRemoved).toContain(win.id);
        // Only the closing message: no signing or error state is sent after the page's request has ended.
        expect(dialog.posted.filter(m => m.kind === "state")).toEqual([{ kind: "state", phase: "closed" }]);
    });

    it("SI-19: the lifetime of a request (330 s) ends it with NotAllowedError", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        await openConsent(h, bridge);
        h.advance(330_001);
        h.manager.sweep();
        await settle();
        expect(decisions(bridge).at(-1)).toMatchObject({ d: "reject", code: "NotAllowedError" });
    });

    it("SI-1: a bridge sending a forged result or a decision for a call it does not own changes nothing", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "create", createOpts());
        bridge.emit({ kind: "decision", callId: 1, d: "fallthrough" });
        bridge.emit({ kind: "result", callId: 1, d: "asserted", id: "AAAA", rawId: "AAAA", clientDataJSON: "x", authenticatorData: "x", signature: "x", userHandle: null });
        await settle();
        expect(h.windowsCreated).toHaveLength(0);
        expect(h.rpcCalls.some(c => c.method === "CreatePasskey")).toBe(false);
    });
});

describe("Option B: get signature check (contract step 6)", () => {
    const credId = bytesOf(32, 42);
    const rpc = (reply: (params: any) => unknown) => (method: string, params: any) =>
        method === "FindPasskeys"
            ? { result: { passkeys: [passkeyInfo(credId)], databases: [] } }
            : method === "GetPasskeyAssertion"
              ? { result: reply(params) }
              : { error: { message: "PASSKEY_INTERNAL" } };

    // Starts a get for the one passkey, approves it, and returns the harness, bridge and dialog.
    async function approveGet(reply: (params: any) => unknown) {
        const h = buildHarness({ rpc: rpc(reply) });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await begin(h, bridge, "get", getOpts({ allowIds: [] }));
        const { dialog } = await openConsent(h, bridge);
        await arm(h, dialog);
        dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { candidateIndex: 0 } });
        await settle();
        return { h, bridge, dialog };
    }

    // One bit flipped inside r of a well-formed DER signature: the shape is still valid, the signature is not.
    const withFlippedR = (reply: any) => {
        const sig = base64urlDecode(reply.signature, 8, 72);
        sig[3 + sig[3]] ^= 0x01;
        return { ...reply, signature: enc(sig) };
    };

    it("Option B: get: a bit flipped inside a well-formed signature is refused; the error phase says PASSKEY_SIGNATURE_INVALID", async () => {
        const { bridge, dialog } = await approveGet(params => withFlippedR(assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson)));
        expect(findKind(bridge, "result")).toBeUndefined();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_SIGNATURE_INVALID" });
    });

    it("Option B: get: after the signature refusal, Cancel rejects NotAllowedError to the page", async () => {
        const { bridge, dialog } = await approveGet(params => withFlippedR(assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson)));
        dialog.emit({ kind: "decide", action: "cancel", trusted: true, focused: true });
        await settle();
        expect(decisions(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "reject", code: "NotAllowedError" });
    });

    it("Option B: get: a signature from a key other than the reported one is refused with PASSKEY_SIGNATURE_INVALID", async () => {
        const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
        const { bridge, dialog } = await approveGet(params =>
            assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson, other.privateKey, undefined)
        );
        expect(findKind(bridge, "result")).toBeUndefined();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_SIGNATURE_INVALID" });
    });

    it("Option B: get: a good signed reply still completes and the page gets the asserted result", async () => {
        const { bridge, dialog } = await approveGet(params => assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson));
        expect(dialog.posted).toContainEqual({ kind: "state", phase: "signing" });
        expect(findKind(dialog, "state")).toMatchObject({ phase: "closed" });
        expect(findKind(bridge, "result")).toMatchObject({ kind: "result", d: "asserted", id: enc(credId) });
    });

    it("Option B: get: a reply without credentialPublicKey is a shape error, PASSKEY_INTERNAL, not a signature refusal", async () => {
        const { bridge, dialog } = await approveGet(params => {
            const reply: any = assertionReply(params.rpId, credId, 0x01, 0, params.clientDataJson);
            delete reply.credentialPublicKey;
            return reply;
        });
        expect(findKind(bridge, "result")).toBeUndefined();
        expect(findKind(dialog, "state")).toMatchObject({ phase: "error", errorCode: "PASSKEY_INTERNAL" });
    });
});
