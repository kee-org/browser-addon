// Automatic passkey upgrades (F4, PASSKEYS_V2 4.4): the pure rules, every gate of the flow (each one failing alone),
// the 24-hour attempt record, the UP rule for a conditional create only, and the notice the popup is given once.
// Driven through PasskeyManager with fakes (harness/backgroundHarness).
import { describe, expect, it, vi } from "vitest";
import { RejectCode } from "../../passkeys/errors";
import {
    bridgeSender,
    buildHarness,
    bytesOf,
    createOpts,
    createReply,
    enc,
    fakePort,
    goodHints,
    PAGE_ORIGIN,
    RP_ID,
    sha256,
    settle,
    type FakePort
} from "./harness/backgroundHarness";
import {
    ATTEMPT_WINDOW_MS,
    NOTICE_TTL_MS,
    UPGRADE_ATTEMPTS_KEY,
    UPGRADE_NOTICE_KEY,
    attemptKey,
    attemptRecorded,
    noticeFresh,
    readAttempts,
    sanitizeTitle,
    usernameRuleHolds,
    withAttempt
} from "../../background/passkeys/autoUpgrade";
import { flagsAreValid, verifyCreateResult } from "../../background/passkeys/serverResultVerification";
import { Op } from "../../passkeys/messages";
import { SignInFlowTracker } from "../../background/signInFlow";
import { removalNotice, deliverRemovePasskeyResult } from "../../popup/removePasskeyFlow";
import { deliverUpgradeNotice, requestUpgradeNotice, undoUpgradeNotice, upgradeNotice } from "../../popup/upgradeNoticeFlow";

const DB = "/db/a.kdbx";
// The entry the server reports in createReply, so the reply names the entry Kee asked for.
const ENTRY = "11111111111111111111111111111111";
const CRED = bytesOf(32, 42);
const TITLE = "Example login";
const MIN = 60 * 1000;
// Flags without UP: attested (AT), backup eligible (BE) and backup state (BS). A conditional create has UP unset.
const FLAGS_NO_UP = 0x58;
// The same with UP set, which a conditional create must not carry.
const FLAGS_WITH_UP = 0x59;

const conditional = (overrides: Record<string, unknown> = {}) => createOpts({ mediation: "conditional", ...overrides });
const decisions = (port: FakePort) => port.posted.filter(m => m.kind === "decision");
const lastDecision = (port: FakePort) => decisions(port).at(-1);
const claims = (port: FakePort) => port.posted.filter(m => m.kind === "claim");
const results = (port: FakePort) => port.posted.filter(m => m.kind === "result");

interface Setup {
    settings?: Partial<{ enabled: boolean; autoUpgrade: boolean; siteDisabled: () => boolean }>;
    filled?: { uuid: string; dbFileName: string } | undefined;
    candidates?: any[] | null;
    appReady?: boolean;
    passkeys?: unknown[];
    databases?: unknown[];
    createFlags?: number;
    createError?: string;
    findError?: string;
}

// The manager with the upgrade rules switched on, a Kee-filled entry in the tab, and one entry that can take a passkey.
function setup(over: Setup = {}) {
    const state = {
        passkeys: over.passkeys ?? ([] as unknown[]),
        databases: over.databases ?? [{ dbFileName: DB, dbName: "A", canCreate: true }],
        createFlags: over.createFlags ?? FLAGS_NO_UP,
        createError: over.createError,
        findError: over.findError
    };
    const notifyUpgrade = vi.fn();
    const h: ReturnType<typeof buildHarness> = buildHarness({
        settings: () => ({
            enabled: over.settings?.enabled ?? true,
            autoUpgrade: over.settings?.autoUpgrade ?? true,
            mruGroup: {},
            siteDisabled: over.settings?.siteDisabled ?? (() => false)
        }),
        filledEntry: () => ("filled" in over ? over.filled : { uuid: ENTRY, dbFileName: DB }),
        existingEntryCandidates: async () =>
            "candidates" in over
                ? (over.candidates ?? [])
                : [{ entryUuid: ENTRY, title: TITLE, username: "alice@example.com", dbFileName: DB, session: h.sessionA }],
        appReady: () => over.appReady ?? true,
        notifyUpgrade,
        rpc: (method: string, params: any) => {
            if (method === "FindPasskeys") {
                if (state.findError) return { error: { message: state.findError } };
                return { result: { passkeys: state.passkeys, databases: state.databases } };
            }
            if (method === "CreatePasskey") {
                if (state.createError) return { error: { message: state.createError } };
                return { result: createReply(params.rpId, CRED, state.createFlags) };
            }
            return { error: { message: "PASSKEY_NOT_FOUND" } };
        }
    });
    const bridge = fakePort(bridgeSender());
    h.manager.onBridgePort(bridge);
    return { h, bridge, notifyUpgrade };
}

function begin(bridge: FakePort, opts = conditional(), callId = 1, hints = goodHints({ activation: null })) {
    bridge.emit({ kind: "begin", callId, op: "create", opts, hints });
}

// The whole successful path: the begin, the claim the bridge answers, and the create the server answers.
async function runUpgrade(h: ReturnType<typeof buildHarness>, bridge: FakePort, opts = conditional(), callId = 1) {
    begin(bridge, opts, callId);
    await settle();
    bridge.emit({ kind: "claimed", callId });
    await settle();
}

const passkeyInfo = {
    entryUuid: "22222222222222222222222222222222",
    dbFileName: DB,
    dbName: "A",
    groupPath: "Root",
    title: "Other",
    username: "bob",
    credentialId: enc(CRED),
    rpId: RP_ID,
    createdAt: null,
    lastUsedAt: null,
    backupEligible: true,
    alg: -7
};

describe("F4: pure rules", () => {
    it("the username rule compares case-insensitively; an empty page name is accepted only for the filled entry", () => {
        expect(usernameRuleHolds("alice@example.com", "ALICE@example.com", true)).toBe(true);
        expect(usernameRuleHolds("alice@example.com", "bob", true)).toBe(false);
        expect(usernameRuleHolds("alice@example.com", "", true)).toBe(true);
        expect(usernameRuleHolds("alice@example.com", "  ", false)).toBe(false);
    });

    it("an attempt is recorded for 24 hours and then no longer", () => {
        const key = attemptKey(ENTRY, RP_ID);
        const at = 1_000_000;
        const attempts = withAttempt({}, key, at);
        expect(attemptRecorded(attempts, key, at + ATTEMPT_WINDOW_MS - 1)).toBe(true);
        expect(attemptRecorded(attempts, key, at + ATTEMPT_WINDOW_MS)).toBe(false);
        expect(attemptRecorded(attempts, attemptKey(ENTRY, "other.example.com"), at)).toBe(false);
    });

    it("withAttempt drops attempts older than the window", () => {
        const now = 10 * ATTEMPT_WINDOW_MS;
        const kept = withAttempt({ old: now - ATTEMPT_WINDOW_MS - 1, recent: now - 5 }, "new", now);
        expect(Object.keys(kept).sort()).toEqual(["new", "recent"]);
    });

    it("readAttempts keeps only finite numbers", () => {
        expect(readAttempts({ a: 1, b: "x", c: NaN, d: null })).toEqual({ a: 1 });
        expect(readAttempts("nope")).toEqual({});
    });

    it("sanitizeTitle removes control characters, collapses white space and caps the length", () => {
        expect(sanitizeTitle("  Bank\u0000\n\tlogin  ")).toBe("Bank login");
        expect(sanitizeTitle("x".repeat(300))).toHaveLength(100);
    });

    it("a notice is fresh for ten minutes and must have the expected shape", () => {
        const notice = { rpId: RP_ID, title: TITLE, entryUuid: ENTRY, dbFileName: DB, credentialId: enc(CRED), at: 1000 };
        expect(noticeFresh(notice, 1000 + NOTICE_TTL_MS)).toBe(true);
        expect(noticeFresh(notice, 1000 + NOTICE_TTL_MS + 1)).toBe(false);
        expect(noticeFresh({ ...notice, at: undefined }, 1000)).toBe(false);
        expect(noticeFresh(null, 1000)).toBe(false);
    });

    it("the UP rule: a conditional create has UP unset, every other create and every get has it set", () => {
        // Only the flag bits flagsAreValid reads are modelled.
        const ad = (up: boolean, at: boolean) =>
            ({ flags: { up, uv: false, rfu1: false, rfu2: false, ed: false, bs: false, be: false, at } }) as any;
        expect(flagsAreValid(ad(true, false), Op.Get)).toBe(true);
        expect(flagsAreValid(ad(false, false), Op.Get)).toBe(false);
        expect(flagsAreValid(ad(true, true), Op.Create)).toBe(true);
        expect(flagsAreValid(ad(false, true), Op.Create)).toBe(false);
        expect(flagsAreValid(ad(false, true), Op.Create, true)).toBe(true);
        expect(flagsAreValid(ad(true, true), Op.Create, true)).toBe(false);
    });
});

describe("F4: verifyCreateResult accepts UP unset only for a conditional create", () => {
    it("a modal create with UP unset is refused; a conditional create with UP unset is accepted", async () => {
        const reply = createReply(RP_ID, CRED, FLAGS_NO_UP);
        expect(await verifyCreateResult(reply, RP_ID, sha256)).toBeNull();
        expect(await verifyCreateResult(reply, RP_ID, sha256, true)).not.toBeNull();
    });

    it("a conditional create with UP set is refused", async () => {
        expect(await verifyCreateResult(createReply(RP_ID, CRED, FLAGS_WITH_UP), RP_ID, sha256, true)).toBeNull();
    });
});

describe("F4: the upgrade flow", () => {
    it("with every rule holding, the page's create is answered with the new passkey and nothing is shown to the user", async () => {
        const { h, bridge, notifyUpgrade } = setup();
        await runUpgrade(h, bridge);
        expect(claims(bridge)).toHaveLength(1);
        const rpc = h.rpcCalls.find(c => c.method === "CreatePasskey")!;
        expect(rpc.params).toMatchObject({ mediation: "conditional", existingEntryUuid: ENTRY, dbFileName: DB, rpId: RP_ID });
        expect(rpc.session).toBe(h.sessionA);
        expect(results(bridge)).toHaveLength(1);
        expect(results(bridge)[0]).toMatchObject({ kind: "result", callId: 1, d: "created" });
        expect(h.windowsCreated).toHaveLength(0);
        expect(h.popupCalls).toHaveLength(0);
        expect(notifyUpgrade).toHaveBeenCalledWith(RP_ID, TITLE);
    });

    it("the attempt is recorded before the CreatePasskey call", async () => {
        let seenAtCall: unknown = "not called";
        const state = { passkeys: [] as unknown[] };
        const h: ReturnType<typeof buildHarness> = buildHarness({
            settings: () => ({ enabled: true, autoUpgrade: true, mruGroup: {}, siteDisabled: () => false }),
            filledEntry: () => ({ uuid: ENTRY, dbFileName: DB }),
            existingEntryCandidates: async () => [{ entryUuid: ENTRY, title: TITLE, username: "alice@example.com", dbFileName: DB, session: h.sessionA }],
            rpc: (method: string, params: any) => {
                if (method === "FindPasskeys") return { result: { passkeys: state.passkeys, databases: [{ dbFileName: DB, dbName: "A", canCreate: true }] } };
                seenAtCall = h.storageData[UPGRADE_ATTEMPTS_KEY];
                return { result: createReply(params.rpId, CRED, FLAGS_NO_UP) };
            }
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        await runUpgrade(h, bridge);
        expect(seenAtCall).toMatchObject({ [attemptKey(ENTRY, RP_ID)]: expect.any(Number) });
    });

    it("a second attempt for the same entry and RP ID within 24 hours is refused, and allowed again after that", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge);
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);

        h.advance(11 * 1000);
        await runUpgrade(h, bridge, conditional(), 2);
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 2, d: "reject", code: RejectCode.NotAllowed });

        h.advance(ATTEMPT_WINDOW_MS);
        await runUpgrade(h, bridge, conditional(), 3);
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(2);
    });

    it("setting off: the call falls through at once, with no claim and no RPC", async () => {
        const { h, bridge } = setup({ settings: { autoUpgrade: false } });
        begin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(claims(bridge)).toHaveLength(0);
        expect(h.rpcCalls).toHaveLength(0);
    });

    it("no entry filled by Kee in this tab: falls through", async () => {
        const { h, bridge } = setup({ filled: undefined });
        begin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.rpcCalls).toHaveLength(0);
    });

    it("the site disabled for passkeys: falls through", async () => {
        const { h, bridge } = setup({ settings: { siteDisabled: () => true } });
        begin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.rpcCalls).toHaveLength(0);
    });

    it("Kee not connected: falls through", async () => {
        const { h, bridge } = setup({ appReady: false });
        begin(bridge);
        await settle();
        expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.rpcCalls).toHaveLength(0);
    });

    describe("with the setting on and an entry filled, each failing rule rejects with NotAllowedError (the call is claimed first)", () => {
        const expectReject = async (over: Setup, opts = conditional()) => {
            const { h, bridge, notifyUpgrade } = setup(over);
            await runUpgrade(h, bridge, opts);
            expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "reject", code: RejectCode.NotAllowed });
            expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(0);
            expect(results(bridge)).toHaveLength(0);
            expect(notifyUpgrade).not.toHaveBeenCalled();
            return h;
        };

        it("the entry already has a passkey (it is not among the entries that can take one)", async () => {
            await expectReject({ candidates: [] });
        });

        it("the page's user name is another account", async () => {
            await expectReject({ candidates: [{ entryUuid: ENTRY, title: TITLE, username: "bob", dbFileName: DB, session: undefined }] });
        });

        it("the page excludes a credential Kee already holds for this site", async () => {
            await expectReject({ passkeys: [passkeyInfo] }, conditional({ excludeIds: [enc(CRED)] }));
        });

        it("the entry's database does not accept new passkeys", async () => {
            await expectReject({ databases: [{ dbFileName: DB, dbName: "A", canCreate: false }] });
        });

        it("the options Kee cannot serve (attestation direct)", async () => {
            await expectReject({}, conditional({ attestation: "direct" }));
        });

        it("the passkey lookup fails", async () => {
            await expectReject({ findError: "PASSKEY_INTERNAL" });
        });

        it("the server refuses the create", async () => {
            const { h, bridge, notifyUpgrade } = setup({ createError: "PASSKEY_INVALID_ARGUMENT" });
            await runUpgrade(h, bridge);
            expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "reject", code: RejectCode.NotAllowed });
            expect(notifyUpgrade).not.toHaveBeenCalled();
        });

        it("the server's reply has UP set for a conditional create", async () => {
            const { h, bridge, notifyUpgrade } = setup({ createFlags: FLAGS_WITH_UP });
            await runUpgrade(h, bridge);
            expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);
            expect(lastDecision(bridge)).toEqual({ kind: "decision", callId: 1, d: "reject", code: RejectCode.NotAllowed });
            expect(results(bridge)).toHaveLength(0);
            expect(notifyUpgrade).not.toHaveBeenCalled();
        });
    });

    it("an empty page user name is accepted for the entry Kee filled", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge, conditional({ userName: "" }));
        expect(results(bridge)[0]).toMatchObject({ d: "created" });
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(1);
    });

    it("the user name matches case-insensitively", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge, conditional({ userName: "Alice@Example.com" }));
        expect(results(bridge)[0]).toMatchObject({ d: "created" });
    });

    it("a conditional create with no claim from the bridge sends nothing", async () => {
        const { h, bridge } = setup();
        begin(bridge);
        await settle();
        expect(claims(bridge)).toHaveLength(1);
        bridge.emit({ kind: "refused", callId: 1 });
        await settle();
        expect(h.rpcCalls.filter(c => c.method === "CreatePasskey")).toHaveLength(0);
    });
});

describe("F4: the notice for the popup", () => {
    it("is handed out once, and not after it has expired", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge);
        const notice = await h.manager.takeUpgradeNotice();
        expect(notice).toEqual({ rpId: RP_ID, title: TITLE, entryUuid: ENTRY, dbFileName: DB, credentialId: enc(CRED) });
        expect(await h.manager.takeUpgradeNotice()).toBeNull();
    });

    it("a stale notice is dropped", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge);
        h.advance(NOTICE_TTL_MS + 1);
        expect(await h.manager.takeUpgradeNotice()).toBeNull();
    });

    it("the stored record holds identifiers only, no secrets", async () => {
        const { h, bridge } = setup();
        await runUpgrade(h, bridge);
        const stored = h.storageData[UPGRADE_NOTICE_KEY] as Record<string, unknown>;
        expect(Object.keys(stored).sort()).toEqual(["at", "credentialId", "dbFileName", "entryUuid", "rpId", "title"]);
    });

    it("is absent when no upgrade happened", async () => {
        const { h } = setup();
        expect(await h.manager.takeUpgradeNotice()).toBeNull();
    });
});

describe("F4: the popup notice and Undo", () => {
    it("Undo sends RemovePasskey in mode passkey for the upgraded entry, and then shows the result", async () => {
        const notice = { rpId: RP_ID, title: TITLE, entryUuid: ENTRY, dbFileName: DB, credentialId: enc(CRED) };
        deliverUpgradeNotice(notice);
        expect(upgradeNotice.value).toEqual(notice);
        const sent: any[] = [];
        requestUpgradeNotice(m => sent.push(m));
        expect(sent[0]).toEqual({ action: "takePasskeyUpgradeNotice" });

        const send = vi.fn((m: any) => sent.push(m));
        const done = undoUpgradeNotice(send);
        expect(send).toHaveBeenCalledWith({
            action: "removePasskey",
            removePasskey: { entryUuid: ENTRY, dbFileName: DB, credentialId: enc(CRED), mode: "passkey" }
        });
        deliverRemovePasskeyResult({ ok: true });
        await done;
        expect(upgradeNotice.value).toBeNull();
        expect(removalNotice.value).toEqual({ key: "passkey_removed", ok: true });
    });
});
