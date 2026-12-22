// F2 (PASSKEYS_V2_PLAN 4.2): adding a passkey to an existing entry, and the group choice for a new entry.
// Drives the real PasskeyManager through the fake bridge and consent window of the harness.

import { describe, expect, it, vi } from "vitest";
import { buildHarness, bridgeSender, createOpts, createReply, dialogSender, bytesOf, fakePort, goodHints, settle, type FakePort } from "./harness/backgroundHarness";
import { buildCreateView, dialogContextFor } from "../../background/passkeys/dialogContext";
import { rankExisting, defaultExistingIndexOf, EXISTING_MAX } from "../../background/passkeys/existingCandidates";
import { parseBackgroundToDialog, parseDialogToBackground, Op, Uv } from "../../passkeys/messages";
import { GROUP_LIST_MAX } from "../../passkeys/constants";
import type { PasskeyRequest } from "../../background/passkeys/PasskeyRequest";
import type { ExistingSource } from "../../background/passkeys/PasskeyManager";

const DB_A = "/db/a.kdbx";
const DB_B = "/db/b.kdbx";
const DB_C = "/db/c.kdbx";
const DB_D = "/db/d.kdbx";
const U = (c: string) => c.repeat(32);

function session(name: string) {
    return { name, features: () => ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"] };
}

function source(entryUuid: string, title: string, username: string, dbFileName: string, s: object): ExistingSource {
    return { entryUuid, title, username, dbFileName, session: s as ExistingSource["session"] };
}

// One FindPasskeys answer per session name, and CreatePasskey answered with a valid reply unless `create` says otherwise.
function fakeRpc(
    plan: Record<string, { databases?: unknown[]; passkeys?: unknown[] }>,
    create: (params: any) => { result?: unknown; error?: { message: string } } = p => ({ result: createReply(p.rpId, bytesOf(32, 42)) })
) {
    const calls: Array<{ session: string; method: string; params: any }> = [];
    const rpcSend = vi.fn(async (s: any, method: string, params: any[]) => {
        calls.push({ session: s.name, method, params: params[0] });
        if (method === "FindPasskeys") {
            const p = plan[s.name] ?? {};
            return [{ resultWrapper: { result: { passkeys: p.passkeys ?? [], databases: p.databases ?? [] } } }];
        }
        if (method === "CreatePasskey") return [{ resultWrapper: create(params[0]) }];
        return [{ resultWrapper: { error: { message: "PASSKEY_NOT_FOUND" } } }];
    });
    return { rpcSend, calls, createCalls: () => calls.filter(c => c.method === "CreatePasskey") };
}

const creatable = (dbFileName: string, dbName = "A") => ({ dbFileName, dbName, canCreate: true });

// Begins a create call and claims it. Returns the bridge; the consent window is opened by openConsent.
async function beginCreate(h: ReturnType<typeof buildHarness>, callId = 1) {
    const bridge = fakePort(bridgeSender());
    h.manager.onBridgePort(bridge);
    bridge.emit({ kind: "begin", callId, op: "create", opts: createOpts(), hints: goodHints() });
    await settle();
    return bridge;
}

async function openConsent(h: ReturnType<typeof buildHarness>, bridge: FakePort, callId = 1) {
    bridge.emit({ kind: "claimed", callId });
    await settle();
    const win = h.windowsCreated[h.windowsCreated.length - 1];
    const dialog = fakePort(dialogSender(win.id, win.url));
    h.manager.onDialogPort(dialog);
    dialog.emit({ kind: "hello", token: win.url.split("#t=")[1] });
    await settle();
    return dialog;
}

async function openCreate(h: ReturnType<typeof buildHarness>) {
    const bridge = await beginCreate(h);
    const dialog = await openConsent(h, bridge);
    return { bridge, dialog };
}

async function approve(h: ReturnType<typeof buildHarness>, dialog: FakePort, selection: Record<string, unknown> | undefined) {
    dialog.emit({ kind: "rendered" });
    dialog.emit({ kind: "armed" });
    h.advance(800);
    dialog.emit({ kind: "decide", action: "approve", trusted: true, focused: true, selection });
    await settle();
}

const contextOf = (dialog: FakePort) => dialog.posted.find(m => m.kind === "context");
const decisionsOf = (bridge: FakePort) => bridge.posted.filter(m => m.kind === "decision");

describe("F2: lookups for create", () => {
    it("F2: the existing-entry lookup starts together with FindPasskeys, before either reply is awaited", async () => {
        const events: string[] = [];
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        let releaseFind: () => void = () => undefined;
        const rpcSend = vi.fn((sess: any, method: string, params: any[]): Promise<any> => {
            events.push(method);
            if (method !== "FindPasskeys") return fake.rpcSend(sess, method, params);
            return new Promise(resolve => {
                releaseFind = () => resolve([{ resultWrapper: { result: { passkeys: [], databases: [creatable(DB_A)] } } }]);
            });
        });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend,
            existingEntryCandidates: async () => {
                events.push("candidates");
                return [];
            }
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        expect(events).toEqual(["FindPasskeys", "candidates"]);
        releaseFind();
        await settle();
        expect(bridge.posted.some(m => m.kind === "claim")).toBe(true);
    });

    it("F2: a slow existing-entry lookup gives no candidates, the create still proceeds, and it is not a fall-through", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: () => new Promise<ExistingSource[]>(() => undefined)
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        expect(bridge.posted.some(m => m.kind === "claim")).toBe(false);
        h.fire(2500);
        await settle();
        expect(bridge.posted.some(m => m.kind === "claim")).toBe(true);
        const dialog = await openConsent(h, bridge);
        expect(contextOf(dialog)).toMatchObject({ op: "create", existingEntries: [] });
        expect(decisionsOf(bridge).filter(m => m.d === "fallthrough")).toHaveLength(0);
    });

    it("F2: a failing existing-entry lookup gives no candidates, and the create still proceeds", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => {
                throw new Error("store unavailable");
            }
        });
        const { dialog } = await openCreate(h);
        expect(contextOf(dialog)).toMatchObject({ op: "create", existingEntries: [] });
    });

    it("F2: candidates never cause a fall-through: with no creatable database the call still falls through", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [{ dbFileName: DB_A, dbName: "A", canCreate: false }] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice@example.com", DB_A, s)]
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        expect(decisionsOf(bridge).at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("F2: only candidates in a creatable database of the same session are kept", async () => {
        const sA = session("A");
        const sB = session("B");
        const fake = fakeRpc({
            A: { databases: [creatable(DB_A), { dbFileName: DB_D, dbName: "D", canCreate: false }] },
            B: { databases: [creatable(DB_C, "C")] }
        });
        const h = buildHarness({
            sessions: () => [sA, sB],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [
                source(U("1"), "X1", "bob", DB_A, sA), // kept
                source(U("2"), "X2", "bob", DB_A, sB), // wrong session for this database
                source(U("3"), "X3", "bob", DB_C, sB), // kept
                source(U("4"), "X4", "bob", DB_D, sA) // database is not creatable
            ]
        });
        const { dialog } = await openCreate(h);
        expect(contextOf(dialog).existingEntries.map((e: any) => [e.title, e.dbIndex])).toEqual([
            ["X1", 0],
            ["X3", 1]
        ]);
    });

    it("F2: ranking: the flow entry first, then the exact username (case-insensitive), then the rest; at most five", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const names = ["bob", "alice@example.com", "carol", "ALICE@example.com", "dave", "erin", "frank"];
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => names.map((u, i) => source(U(String(i)), `T${i}`, u, DB_A, s)),
            flowEntry: () => ({ uuid: U("6"), dbFileName: DB_A })
        });
        const { dialog } = await openCreate(h);
        const titles = contextOf(dialog).existingEntries.map((e: any) => e.title);
        // T6 is the flow entry; T1 and T3 match the account name; the rest keep their order and the list stops at five.
        expect(titles).toEqual(["T6", "T1", "T3", "T0", "T2"]);
        expect(titles).toHaveLength(EXISTING_MAX);
        // Two username matches: no default.
        expect(contextOf(dialog).defaultExistingIndex).toBe(-1);
    });

    it("F2: defaultExistingIndex is the index of the only username match, and -1 when there is none", () => {
        const only = [
            { entryUuid: U("0"), title: "T0", username: "bob", dbFileName: DB_A, dbIndex: 0 },
            { entryUuid: U("1"), title: "T1", username: "Alice@Example.com", dbFileName: DB_A, dbIndex: 0 }
        ];
        const ranked = rankExisting(only, { uuid: U("0"), dbFileName: DB_A }, "alice@example.com");
        expect(ranked.map(e => e.title)).toEqual(["T0", "T1"]);
        expect(defaultExistingIndexOf(ranked.map(e => e.username), "alice@example.com")).toBe(1);
        expect(defaultExistingIndexOf(["bob", "carol"], "alice@example.com")).toBe(-1);
        expect(defaultExistingIndexOf(["", ""], "")).toBe(-1);
    });

    it("F2: the create context carries no uuids, file names or credential ids", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice@example.com", DB_A, s)],
            groupsFor: () => [{ uuid: U("g"), path: "Root" }]
        });
        const { dialog } = await openCreate(h);
        const json = JSON.stringify(contextOf(dialog));
        expect(json).not.toContain(U("a"));
        expect(json).not.toContain(U("g"));
        expect(json).not.toContain(DB_A);
        expect(json).not.toMatch(/uuid|credentialId|dbFileName/i);
        expect(json).toContain("Example");
    });
});

describe("F2: the create context", () => {
    const base = {
        origin: "https://login.example.com",
        rpId: "login.example.com",
        userName: "alice",
        mruGroupFor: () => undefined
    };

    it("F2: databases carry defaultGroupIndex: the MRU group when it is listed, else the root, else -1", () => {
        const view = buildCreateView({
            ...base,
            databases: [
                {
                    dbFileName: DB_A,
                    name: "A",
                    groups: [
                        { uuid: U("r"), path: "Root" },
                        { uuid: U("c1"), path: "Root / One" },
                        { uuid: U("c2"), path: "Root / Two" }
                    ]
                },
                { dbFileName: DB_B, name: "B", groups: [{ uuid: U("rb"), path: "Other" }] },
                { dbFileName: DB_C, name: "C", groups: [] }
            ],
            existing: [],
            mruGroupFor: f => (f === DB_A ? U("c2") : f === DB_B ? "missing-uuid" : undefined)
        });
        expect(view.databases.map(d => d.defaultGroupIndex)).toEqual([2, 3, -1]);
        expect(view.groups).toEqual([
            { index: 0, dbIndex: 0, path: "Root" },
            { index: 1, dbIndex: 0, path: "Root / One" },
            { index: 2, dbIndex: 0, path: "Root / Two" },
            { index: 3, dbIndex: 1, path: "Other" }
        ]);
        // A default the server should use: the MRU group, or null (root) when the MRU group is not listed.
        expect(view.defaultParentUuid).toEqual([U("c2"), null, null]);
    });

    it("F2: the group list is capped and kept within the message budget, and the context still passes the schema", () => {
        const groups = Array.from({ length: 800 }, (_, i) => ({ uuid: U(String(i % 10)) + i, path: "x".repeat(200) + i }));
        const view = buildCreateView({ ...base, databases: [{ dbFileName: DB_A, name: "A", groups }], existing: [] });
        expect(view.groups.length).toBeGreaterThan(0);
        expect(view.groups.length).toBeLessThanOrEqual(GROUP_LIST_MAX);
        const createUser = { userId: "AQ", userName: "alice", userDisplayName: "A", rpName: "R", credProps: true };
        const req = {
            op: Op.Create,
            origin: base.origin,
            rpId: base.rpId,
            uv: Uv.Preferred,
            userTimeoutMs: 1,
            candidates: [],
            excludedHit: false,
            createUser
        } as unknown as PasskeyRequest;
        const ctx = dialogContextFor(req, view);
        expect(parseBackgroundToDialog(ctx)).not.toBeNull();
        expect(JSON.stringify(ctx).length).toBeLessThan(32 * 1024);
    });
});

describe("F2: the message shapes", () => {
    const create = {
        kind: "context",
        op: "create",
        origin: "https://login.example.com",
        rpId: "login.example.com",
        idn: false,
        rpNameDisplay: "Example",
        userNameDisplay: "alice",
        userDisplayNameDisplay: "Alice",
        timeoutMs: 60000,
        uv: "preferred",
        excluded: false,
        databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }],
        groups: [{ index: 0, dbIndex: 0, path: "Root" }],
        existingEntries: [{ index: 0, title: "Example", username: "alice", dbIndex: 0 }],
        defaultExistingIndex: 0
    };
    const get = {
        kind: "context",
        op: "get",
        origin: "https://login.example.com",
        rpId: "login.example.com",
        idn: false,
        rpNameDisplay: "Example",
        userNameDisplay: "alice",
        userDisplayNameDisplay: "Alice",
        timeoutMs: 60000,
        uv: "preferred",
        excluded: false,
        candidates: [{ index: 0, username: "alice", title: "Example", dbName: "Main", groupPath: "Root", createdAt: "" }]
    };

    it("F2: a create context requires the new members", () => {
        expect(parseBackgroundToDialog(create)).not.toBeNull();
        const { groups: _g, ...noGroups } = create;
        expect(parseBackgroundToDialog(noGroups)).toBeNull();
        const { defaultExistingIndex: _d, ...noDefault } = create;
        expect(parseBackgroundToDialog(noDefault)).toBeNull();
        expect(parseBackgroundToDialog({ ...create, databases: [{ index: 0, name: "Main" }] })).toBeNull();
        expect(parseBackgroundToDialog({ ...create, existingEntries: [{ index: 0, title: "E", username: "u" }] })).toBeNull();
        expect(parseBackgroundToDialog({ ...create, defaultExistingIndex: -2 })).toBeNull();
    });

    it("F2: a get context has no create members", () => {
        expect(parseBackgroundToDialog(get)).not.toBeNull();
        expect(parseBackgroundToDialog({ ...get, groups: [] })).toBeNull();
        expect(parseBackgroundToDialog({ ...get, defaultExistingIndex: -1 })).toBeNull();
        expect(parseBackgroundToDialog({ ...get, existingEntries: [] })).toBeNull();
    });

    it("F2: a selection takes groupIndex; groupUuid and out-of-range values are refused", () => {
        const decide = (selection: unknown) => parseDialogToBackground({ kind: "decide", action: "approve", trusted: true, focused: true, selection });
        expect(decide({ dbIndex: 0, groupIndex: 2 })).not.toBeNull();
        expect(decide({ dbIndex: 0, groupUuid: "0123" })).toBeNull();
        expect(decide({ groupIndex: -1 })).toBeNull();
        expect(decide({ mode: "existing", existingIndex: 0 })).not.toBeNull();
    });
});

describe("F2: selection", () => {
    it("F2: an existing entry: CreatePasskey carries existingEntryUuid, that database, and no parent group", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice", DB_A, s)]
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { mode: "existing", existingIndex: 0 });
        expect(fake.createCalls()).toEqual([
            expect.objectContaining({
                session: "A",
                params: expect.objectContaining({ existingEntryUuid: U("a"), dbFileName: DB_A, parentGroupUuid: null })
            })
        ]);
    });

    it("F2: a new entry with groupIndex: parentGroupUuid is that group's uuid, in its database", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            groupsFor: () => [
                { uuid: U("r"), path: "Root" },
                { uuid: U("c"), path: "Root / Work" }
            ]
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0, groupIndex: 1 });
        expect(fake.createCalls()[0].params).toMatchObject({ existingEntryUuid: null, parentGroupUuid: U("c"), dbFileName: DB_A });
    });

    it("F2: a groupIndex that belongs to another database is refused with no RPC, and the request stays open", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A), creatable(DB_B, "B")] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            groupsFor: f => (f === DB_A ? [{ uuid: U("ga"), path: "A" }] : [{ uuid: U("gb"), path: "B" }])
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0, groupIndex: 1 });
        expect(fake.createCalls()).toHaveLength(0);
        await approve(h, dialog, { dbIndex: 1, groupIndex: 1 });
        expect(fake.createCalls()).toHaveLength(1);
        expect(fake.createCalls()[0].params).toMatchObject({ dbFileName: DB_B, parentGroupUuid: U("gb") });
    });

    it("F2: an out-of-range existingIndex is refused with no RPC", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice", DB_A, s)]
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { mode: "existing", existingIndex: 1 });
        await approve(h, dialog, { mode: "existing" });
        expect(fake.createCalls()).toHaveLength(0);
    });

    it("F2: a group uuid in the selection rejects the whole message, so nothing is created", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({ sessions: () => [s], rpcSend: fake.rpcSend });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0, groupUuid: U("g") });
        expect(fake.createCalls()).toHaveLength(0);
    });

    it("F2: with no groupIndex the MRU group is used when it is listed, otherwise null", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            settings: () => ({ enabled: true, autoUpgrade: false, mruGroup: { [DB_A]: U("c") }, siteDisabled: () => false }),
            groupsFor: () => [
                { uuid: U("r"), path: "Root" },
                { uuid: U("c"), path: "Root / Work" }
            ]
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0 });
        expect(fake.createCalls()[0].params.parentGroupUuid).toBe(U("c"));
    });

    it("F2: with no groupIndex and no listed MRU group the parent is null", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            settings: () => ({ enabled: true, autoUpgrade: false, mruGroup: { [DB_A]: U("gone") }, siteDisabled: () => false }),
            groupsFor: () => [{ uuid: U("r"), path: "Root" }]
        });
        const { dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0 });
        expect(fake.createCalls()[0].params.parentGroupUuid).toBeNull();
    });
});

describe("F2: the MRU group", () => {
    const groupsFor = () => [
        { uuid: U("r"), path: "Root" },
        { uuid: U("c"), path: "Root / Work" }
    ];

    it("F2: remembered after a verified create with an explicit group choice", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h = buildHarness({ sessions: () => [s], rpcSend: fake.rpcSend, groupsFor });
        const { bridge, dialog } = await openCreate(h);
        await approve(h, dialog, { dbIndex: 0, groupIndex: 1 });
        expect(bridge.posted.some(m => m.kind === "result" && m.d === "created")).toBe(true);
        expect(h.remembered).toEqual([{ dbFileName: DB_A, groupUuid: U("c") }]);
    });

    it("F2: not remembered when the group was not chosen, when the entry is existing, or when the server refuses", async () => {
        const s = session("A");
        const defaultOnly = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h1 = buildHarness({ sessions: () => [s], rpcSend: defaultOnly.rpcSend, groupsFor });
        const first = await openCreate(h1);
        await approve(h1, first.dialog, { dbIndex: 0 });
        expect(h1.remembered).toEqual([]);

        const existing = fakeRpc({ A: { databases: [creatable(DB_A)] } });
        const h2 = buildHarness({
            sessions: () => [s],
            rpcSend: existing.rpcSend,
            groupsFor,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice", DB_A, s)]
        });
        const second = await openCreate(h2);
        await approve(h2, second.dialog, { mode: "existing", existingIndex: 0 });
        expect(h2.remembered).toEqual([]);

        const refused = fakeRpc({ A: { databases: [creatable(DB_A)] } }, () => ({ error: { message: "PASSKEY_STORAGE_FAILED: no" } }));
        const h3 = buildHarness({ sessions: () => [s], rpcSend: refused.rpcSend, groupsFor });
        const third = await openCreate(h3);
        await approve(h3, third.dialog, { dbIndex: 0, groupIndex: 1 });
        expect(h3.remembered).toEqual([]);
    });
});

describe("F2: a server refusal after choosing an existing entry", () => {
    it("F2: the error is shown in the consent window, and 'use the browser' still falls through", async () => {
        const s = session("A");
        const fake = fakeRpc({ A: { databases: [creatable(DB_A)] } }, () => ({ error: { message: "PASSKEY_INVALID_ARGUMENT: entry has a passkey" } }));
        const h = buildHarness({
            sessions: () => [s],
            rpcSend: fake.rpcSend,
            existingEntryCandidates: async () => [source(U("a"), "Example", "alice", DB_A, s)]
        });
        const { bridge, dialog } = await openCreate(h);
        await approve(h, dialog, { mode: "existing", existingIndex: 0 });
        expect(dialog.posted.filter(m => m.kind === "state").at(-1)).toMatchObject({ phase: "error", errorCode: "PASSKEY_INVALID_ARGUMENT" });
        dialog.emit({ kind: "decide", action: "useBrowser", trusted: true, focused: true });
        await settle();
        bridge.emit({ kind: "focusState", callId: 1, focused: true, visible: true });
        await settle();
        expect(bridge.posted.at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.remembered).toEqual([]);
    });
});
