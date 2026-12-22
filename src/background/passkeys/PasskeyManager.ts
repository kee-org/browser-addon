// Orchestrates passkey requests in the background (PASSKEYS_PLAN sections 9, 10, 15.1). It owns the
// bridge ports and the consent-window ports, the request state machine, the claim protocol and the
// fall-through and reject decisions. Every outside effect is injected through PasskeyEnv, so the whole
// flow is tested with fakes (passkeyDeps.ts wires the real browser and KeePassRPC).

import { BridgeKind, Decided, DialogAction, DialogKind, DialogPhase, Op, SelectionMode, Uv } from "../../passkeys/messages";
import type { BackgroundToIsolated, DialogToBackground, IsolatedToBackground, BackgroundToDialog } from "../../passkeys/messages";
import { parseBackgroundToDialog, parseBackgroundToIsolated, parseDialogToBackground, parseIsolatedToBackground } from "../../passkeys/messages";
import type { PlainCreateOptions, PlainGetOptions } from "../../passkeys/optionsSchema";
import { RejectCode, PasskeyErrorCode } from "../../passkeys/errors";
import { buildClientDataJSON } from "../../passkeys/clientData";
import { validateRpId, type PublicSuffixLookup } from "../../passkeys/rpId";
import { base64urlDecode, base64urlEncode } from "../../passkeys/base64url";
import type { CreatePasskeyRequest, GetPasskeyAssertionRequest } from "../../common/model/PasskeyDTOs";
import { advance, advanceUpgrade, CONDITIONAL_CAP_MS, isTerminal, PasskeyState, toMinimalRecord, type CandidateInfo, type MinimalRecord, type PasskeyRequest } from "./PasskeyRequest";
import { approvalGateFailure } from "./approvalGates";
import { isConsentSurfaceSender, type ConsentSurface, type ConsentSurfaceExpectation } from "./dialogPort";
import { originOfSender, hintsAgree, tabIsForegroundAndFocused, type SenderFacts, type SenderLike } from "./senderContext";
import { createSignalHandler, type SignalHandler } from "./signals";
import { createPasskeyRpc, findPasskeysRpc, getPasskeyAssertionRpc, sameCredentialId, SUPPORTED_ALGORITHMS, type RpcSend, type SessionLike, type TaggedDatabase, type TaggedPasskey } from "./passkeyRpc";
import { SIGNATURE_INVALID, verifyAssertResult, verifyCreateResult, type Digest, type VerifiedCreate, type VerifyEs256 } from "./serverResultVerification";
import { buildCreateView, dialogContextFor, type CreateDatabaseInput, type CreateView } from "./dialogContext";
import { rankExisting, type FlowEntryRef } from "./existingCandidates";
import { closeConsentWindow, openConsentWindow, refocusOriginatingTab, type ActionApi, type TabsApi, type WindowsApi } from "./consentSurface";
import { RequestLimiter } from "./limits";
import { UPGRADE_ATTEMPTS_KEY, UPGRADE_LOOKUP_MS, UPGRADE_NOTICE_KEY, attemptKey, attemptRecorded, noticeFresh, readAttempts, sanitizeTitle, usernameRuleHolds, withAttempt, type UpgradeNotice } from "./autoUpgrade";

export const PASSKEY_REQUESTS_KEY = "passkeyRequests";

// Time budgets (9.3). One budget covers every lookup of the preparing phase (F-05, F-20).
const PREPARE_BUDGET_MS = 2500;
const CLAIM_WAIT_MS = 300;
const RENDER_DEADLINE_MS = 3000;
const SIGN_TIMEOUT_MS = 30000;
const ERROR_AUTO_REJECT_MS = 30000;
const FOCUS_WAIT_MS = 1000;
const LIFETIME_MS = 330000;
const DIALOG_CHECK_MS = 10000;
const DIALOG_SILENCE_MS = 40000;
const DEFAULT_USER_TIMEOUT_MS = 120000;
const MIN_USER_TIMEOUT_MS = 10000;
const MAX_USER_TIMEOUT_MS = 300000;
const MAX_PREPARING = 8;
const ES256 = -7;
// The timers of the consent surface are kept apart from the request's lifetime timers under this key (F3).
const dialogKey = (requestId: string) => `${requestId}/dialog`;

const NO_REPLY = Symbol("no-reply");
type Outcome = "fallthrough" | RejectCode;

// The subset of chrome.runtime.Port used here.
export interface PortLike {
    sender?: SenderLike;
    postMessage(message: unknown): void;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: () => void): void };
}

// Storage for the minimal request records (chrome.storage.session, SI-23).
export interface SessionStorageApi {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
}

// An entry the user could add a passkey to (F2). Its session is the session object the database was
// found in, so a create call goes to the same session (F-10). The title and username stay in the
// background and the consent window; they are never sent anywhere else.
export interface ExistingSource {
    entryUuid: string;
    title: string;
    username: string;
    dbFileName: string;
    session: SessionLike;
}

// Everything the manager needs from the outside world.
export interface PasskeyEnv {
    runtimeId: string;
    dialogUrl: string;
    now(): number;
    random(length: number): Uint8Array;
    digest: Digest;
    verifyEs256: VerifyEs256;
    schedule(ms: number, run: () => void): () => void;
    psl: PublicSuffixLookup;
    windows: WindowsApi;
    tabs: TabsApi;
    // The toolbar popup (chrome.action): the consent page is shown there first (PASSKEYS_V2 4.1).
    action: ActionApi;
    // The consent page's path inside the extension (no leading slash), for the popup URL.
    dialogPath: string;
    // Conditional sign-in (F3): tells the tab's top frame whether a credential is available (one boolean). Never throws.
    pageOffer(tabId: number, available: boolean): void;
    // Conditional sign-in (F3): opens the normal matches popup for a frame, as a field icon click does. Never throws.
    showPasswordMatches(tabId: number, frameId: number): void;
    // The popup the manifest sets for every tab, restored after an override.
    defaultPopup: string;
    storage: SessionStorageApi;
    sessions(): SessionLike[];
    rpcSend: RpcSend;
    appReady(): boolean;
    settings(): { enabled: boolean; autoUpgrade: boolean; mruGroup: Record<string, string>; siteDisabled(origin: string): boolean };
    // Entries that already exist for this origin, in databases whose session can serve passkeys (F2).
    // Never throws: a failure is an empty list.
    existingEntryCandidates(origin: string): Promise<ExistingSource[]>;
    // Groups of the database with this file name, root first. [] when unknown or ambiguous.
    groupsFor(dbFileName: string): { uuid: string; path: string }[];
    // Remembers the group the user chose for a new entry in this database (F2, mruGroup).
    rememberMruGroup(dbFileName: string, groupUuid: string): void;
    // The entry the sign-in flow filled or the user picked in this tab, if there is one (F2 ranking).
    flowEntry(tabId: number, origin: string): FlowEntryRef | undefined;
    // Automatic upgrades (F4): the entry Kee filled in this tab for this site, if it was filled recently. Never throws.
    filledEntry(tabId: number, origin: string): FlowEntryRef | undefined;
    notifyPossibleSave(rpId: string): void;
    // Automatic upgrades (F4): the browser notification after a passkey was added. Never throws.
    notifyUpgrade(rpId: string, title: string): void;
    log(level: "debug" | "warn", message: string): void;
}

interface Conn {
    id: number;
    port: PortLike;
}

interface Held {
    passkeys: TaggedPasskey[];
    databases: TaggedDatabase[];
    // Create only: what the consent window was offered, and what each of its indices means.
    create: CreateView | null;
}

// The target of an approved create: the database (and its session), and either an existing entry or a
// new entry with its parent group. `explicitGroup` is set only when the user chose the group.
interface CreateChoice {
    target: TaggedDatabase;
    existingEntryUuid: string | null;
    parentGroupUuid: string | null;
    explicitGroup: string | null;
}

// The bridge's answers to claim, refuse and queryFocus are routed by (connection, callId).
interface ReplyMessage {
    kind: BridgeKind;
    focused?: boolean;
}

interface Waiter {
    kinds: BridgeKind[];
    resolve(msg: ReplyMessage): void;
}

type BeginMessage = Extract<IsolatedToBackground, { kind: BridgeKind.Begin }>;
type DecideMessage = Extract<DialogToBackground, { kind: DialogKind.Decide }>;

function keyOf(connId: number, callId: number): string {
    return `${connId}:${callId}`;
}

function clampTimeout(ms: number | null): number {
    const value = ms ?? DEFAULT_USER_TIMEOUT_MS;
    return Math.min(MAX_USER_TIMEOUT_MS, Math.max(MIN_USER_TIMEOUT_MS, value));
}

function uvOf(value: string | null): Uv {
    if (value === "discouraged") return Uv.Discouraged;
    return value === "required" ? Uv.Required : Uv.Preferred;
}

function isIndexIn(index: number | undefined, length: number): index is number {
    return typeof index === "number" && Number.isInteger(index) && index >= 0 && index < length;
}

// Options Kee can serve (9.2). Anything else falls through before a window is shown.
function createOptionsSupported(o: PlainCreateOptions): boolean {
    return (
        o.algs.includes(ES256) &&
        !o.unsupportedExtensions &&
        (o.attachment === null || o.attachment === "platform") &&
        o.attestation !== "direct" &&
        o.attestation !== "enterprise" &&
        o.userVerification !== "required"
    );
}

// Conditional mediation is served from the page's field icon (F3). Silent mediation is left to the browser.
function getOptionsSupported(o: PlainGetOptions): boolean {
    return !o.unsupportedExtensions && o.mediation !== "silent" && o.userVerification !== "required";
}

function isConditionalBegin(msg: BeginMessage): boolean {
    return msg.op === Op.Get && (msg.opts as PlainGetOptions).mediation === "conditional";
}

// The passkeys a get request can use: the RP ID's own, with an algorithm Kee can verify, in the allow list when there is one.
function matchingPasskeys(req: PasskeyRequest, passkeys: TaggedPasskey[]): TaggedPasskey[] {
    return passkeys
        .filter(p => p.info.rpId === req.rpId)
        .filter(p => SUPPORTED_ALGORITHMS.includes(p.info.alg))
        .filter(p => req.allowIds.length === 0 || req.allowIds.some(x => sameCredentialId(x, p.info.credentialId)));
}

function isCreateOp(op: Op): boolean {
    return op === Op.Create;
}

// A create that asks for conditional mediation is an automatic upgrade (F4).
function isConditionalCreate(msg: BeginMessage): boolean {
    return msg.op === Op.Create && (msg.opts as PlainCreateOptions).mediation === "conditional";
}

export class PasskeyManager {
    private conns = new Map<number, Conn>();
    private nextConnId = 0;
    private requests = new Map<string, PasskeyRequest>();
    private held = new Map<string, Held>();
    private waiters = new Map<string, Waiter>();
    private lateClaims = new Set<string>();
    private timers = new Map<string, Array<() => void>>();
    private limiter = new RequestLimiter();
    private persistChain: Promise<void> = Promise.resolve();
    // The newest lookup of each conditional request (F3). An older lookup that answers late is ignored.
    private offerSeq = new Map<string, number>();
    // Automatic upgrades (F4): attempt keys whose record is being read or written right now.
    private upgradeInFlight = new Set<string>();

    // Passkey signals (F6) come from the bridge and never touch the request state below.
    private signals: SignalHandler;

    constructor(private env: PasskeyEnv) {
        this.signals = createSignalHandler(env);
    }

    // ---- ports -------------------------------------------------------------------------------

    onBridgePort(port: PortLike): void {
        const conn: Conn = { id: ++this.nextConnId, port };
        this.conns.set(conn.id, conn);
        port.onMessage.addListener(message => this.onBridgeMessage(conn, message));
        port.onDisconnect.addListener(() => this.onBridgeDisconnect(conn));
        this.rawPost(port, { kind: BridgeKind.Ready });
    }

    onDialogPort(port: PortLike): void {
        port.onMessage.addListener(message => this.onDialogMessage(port, message));
        port.onDisconnect.addListener(() => this.onDialogDisconnect(port));
    }

    // Called from chrome.windows.onRemoved for every window (SI-8).
    onWindowRemoved(windowId: number): void {
        for (const req of Array.from(this.requests.values())) {
            if (req.dialogWindowId !== windowId) continue;
            req.dialogWindowId = null;
            this.consentGone(req, "window");
        }
    }

    // Called at startup (before initialisation completes). Non-terminal requests from before a worker
    // restart are never resumed (SI-23): their windows are closed and the record is cleared.
    async restoreAfterRestart(): Promise<void> {
        let stored: Record<string, unknown>;
        try {
            stored = await this.env.storage.get(PASSKEY_REQUESTS_KEY);
        } catch {
            return;
        }
        const records = stored[PASSKEY_REQUESTS_KEY];
        if (records && typeof records === "object") {
            for (const value of Object.values(records as Record<string, unknown>)) {
                // One bad record must not stop initialisation.
                try {
                    await this.cleanUpStaleRecord(value as Partial<MinimalRecord>);
                } catch {
                    this.env.log("warn", "a stale passkey request record could not be cleaned up");
                }
            }
        }
        try {
            await this.env.storage.set({ [PASSKEY_REQUESTS_KEY]: {} });
        } catch {
            this.env.log("warn", "passkey request records could not be cleared");
        }
    }

    private async cleanUpStaleRecord(record: Partial<MinimalRecord> | null): Promise<void> {
        if (!record || typeof record !== "object") return;
        if (typeof record.dialogWindowId === "number") {
            await closeConsentWindow(this.env.windows, record.dialogWindowId);
        }
        // A toolbar popup left overridden by a worker that stopped goes back to the default (PASSKEYS_V2 4.1).
        if (typeof record.overrideTabId === "number") {
            await this.restoreDefaultPopup(record.overrideTabId);
        }
        if (record.state === PasskeyState.Signing && record.op === Op.Create && typeof record.rpId === "string") {
            this.env.notifyPossibleSave(record.rpId);
        }
    }

    // Aborts requests whose absolute lifetime has passed. Run from the 30 s alarm tick.
    sweep(): void {
        const now = this.env.now();
        for (const req of Array.from(this.requests.values())) {
            if (now >= req.expiresAt) this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        }
    }

    // ---- bridge ------------------------------------------------------------------------------

    private onBridgeMessage(conn: Conn, raw: unknown): void {
        const msg = parseIsolatedToBackground(raw);
        if (!msg) return;
        switch (msg.kind) {
            case BridgeKind.Begin:
                void this.onBegin(conn, msg);
                return;
            case BridgeKind.Abort: {
                const req = this.findByCall(conn.id, msg.callId);
                if (req) this.terminate(req, PasskeyState.Aborted, null);
                return;
            }
            case BridgeKind.Claimed:
            case BridgeKind.Refused:
            case BridgeKind.FocusState:
                this.deliverReply(conn, msg);
                return;
            case BridgeKind.Signal:
                this.signals(conn.port.sender, msg);
                return;
        }
    }

    private onBridgeDisconnect(conn: Conn): void {
        for (const req of Array.from(this.requests.values())) {
            if (req.bridgeConnId === conn.id) this.terminate(req, PasskeyState.Aborted, null);
        }
        this.conns.delete(conn.id);
        const prefix = `${conn.id}:`;
        for (const key of Array.from(this.lateClaims)) {
            if (key.startsWith(prefix)) this.lateClaims.delete(key);
        }
    }

    private deliverReply(conn: Conn, msg: ReplyMessage & { callId: number }): void {
        const key = keyOf(conn.id, msg.callId);
        const waiter = this.waiters.get(key);
        if (waiter && waiter.kinds.includes(msg.kind)) {
            this.waiters.delete(key);
            waiter.resolve(msg);
            return;
        }
        // A claim answered after its wait ended: the bridge already committed to Kee, so the page must get
        // an answer rather than wait for the backstop (F-05).
        if (msg.kind === BridgeKind.Claimed && this.lateClaims.delete(key)) {
            this.sendDecision(conn.id, msg.callId, RejectCode.NotAllowed);
        } else if (msg.kind === BridgeKind.Refused) {
            this.lateClaims.delete(key);
        }
    }

    private awaitReply(key: string, kinds: BridgeKind[], ms: number): Promise<ReplyMessage | null> {
        return new Promise(resolve => {
            const waiter: Waiter = {
                kinds,
                resolve: msg => {
                    cancel();
                    resolve(msg);
                }
            };
            const cancel = this.env.schedule(ms, () => {
                if (this.waiters.get(key) === waiter) this.waiters.delete(key);
                resolve(null);
            });
            this.waiters.set(key, waiter);
        });
    }

    private rawPost(port: PortLike, message: unknown): void {
        try {
            port.postMessage(message);
        } catch (err) {
            this.env.log("warn", `passkey bridge port rejected a message: ${String(err)}`);
        }
    }

    private sendBridge(connId: number, message: unknown): void {
        const conn = this.conns.get(connId);
        const valid = parseBackgroundToIsolated(message);
        if (!conn || !valid) return;
        this.rawPost(conn.port, valid);
    }

    private sendDecision(connId: number, callId: number, outcome: Outcome): void {
        const message: BackgroundToIsolated =
            outcome === "fallthrough"
                ? { kind: BridgeKind.Decision, callId, d: Decided.Fallthrough }
                : { kind: BridgeKind.Decision, callId, d: Decided.Reject, code: outcome };
        this.sendBridge(connId, message);
    }

    // ---- begin -------------------------------------------------------------------------------

    private async onBegin(conn: Conn, msg: BeginMessage): Promise<void> {
        if (this.findByCall(conn.id, msg.callId)) return;
        const facts = originOfSender(conn.port.sender, this.env.runtimeId);
        if (!facts) return this.sendDecision(conn.id, msg.callId, "fallthrough");
        if (isConditionalBegin(msg)) return this.onConditionalBegin(conn, msg, facts);
        // A modal call means the page has moved on: a conditional request still listening in this tab ends (F3).
        this.endOffersInTab(facts.tabId);
        if (this.activeForTab(facts.tabId)) return this.claimAndReject(conn, msg.callId);
        if (isConditionalCreate(msg)) return this.onAutoUpgradeBegin(conn, msg, facts);
        const now = this.env.now();
        if (!this.limiter.allowBegin(facts.tabId, facts.origin, now) || this.limiter.isSuppressed(facts.origin, now)) {
            return this.sendDecision(conn.id, msg.callId, "fallthrough");
        }
        const req = this.precheck(conn, msg, facts, now);
        if (!req) return this.sendDecision(conn.id, msg.callId, "fallthrough");
        this.requests.set(req.requestId, req);
        this.persist();
        await this.prepareAndClaim(req, conn, now + PREPARE_BUDGET_MS);
    }

    // A conditional get (F3). It waits in Offered until the user clicks the field icon, and nothing is shown now. It
    // keeps waiting with no candidates too, so an offer can appear when a database opens. Only the cap ends it on a timer.
    private async onConditionalBegin(conn: Conn, msg: BeginMessage, facts: SenderFacts): Promise<void> {
        const now = this.env.now();
        // One conditional request per tab: a new one ends the old one (with fallthrough, never reject).
        for (const old of Array.from(this.requests.values())) {
            if (old.tabId === facts.tabId && old.conditional) this.terminate(old, PasskeyState.Aborted, "fallthrough");
        }
        if (!this.limiter.allowBegin(facts.tabId, facts.origin, now) || this.limiter.isSuppressed(facts.origin, now)) {
            return this.sendDecision(conn.id, msg.callId, "fallthrough");
        }
        const req = this.precheck(conn, msg, facts, now);
        if (!req) return this.sendDecision(conn.id, msg.callId, "fallthrough");
        this.requests.set(req.requestId, req);
        this.addTimer(req.requestId, CONDITIONAL_CAP_MS, () => this.terminate(req, PasskeyState.Aborted, "fallthrough"));
        this.persist();
        await this.lookupOffer(req, PREPARE_BUDGET_MS);
        if (req.state !== PasskeyState.Preparing) return;
        advance(req, PasskeyState.Preparing, PasskeyState.Offered);
        this.sendBridge(conn.id, { kind: BridgeKind.Decision, callId: req.callId, d: Decided.Pending });
        this.syncOffer(req);
        this.persist();
    }

    // Synchronous checks (9.2). Returns the request record when Kee may handle the call.
    private precheck(conn: Conn, msg: BeginMessage, facts: SenderFacts, now: number): PasskeyRequest | null {
        const settings = this.env.settings();
        if (!settings.enabled || settings.siteDisabled(facts.origin)) return null;
        if (!hintsAgree(facts.origin, msg.hints) || !tabIsForegroundAndFocused(conn.port.sender, msg.hints)) return null;
        // A conditional request does not need Kee to be connected now: it waits for a database to open (F3).
        const needsConnection = !isConditionalBegin(msg);
        if (this.consentSurfaceOpen() || this.countPreparing() >= MAX_PREPARING || (needsConnection && !this.env.appReady())) return null;
        if (!this.optionsSupported(msg)) return null;
        const rp = validateRpId(new URL(facts.origin), msg.opts.rpIdRequested, this.env.psl);
        if (!("rpId" in rp)) return null;
        if (msg.op === Op.Create && msg.hints.activation !== true) return null;
        return this.newRequest(conn, msg, facts, rp.rpId, now);
    }

    private optionsSupported(msg: BeginMessage): boolean {
        return isCreateOp(msg.op) ? createOptionsSupported(msg.opts as PlainCreateOptions) : getOptionsSupported(msg.opts as PlainGetOptions);
    }

    private newRequest(conn: Conn, msg: BeginMessage, facts: SenderFacts, rpId: string, now: number): PasskeyRequest | null {
        const clientDataJSON = buildClientDataJSON(msg.op === Op.Create ? "create" : "get", msg.opts.challenge, facts.origin);
        if (clientDataJSON === null) return null;
        const opts = msg.opts;
        const isCreate = isCreateOp(msg.op);
        const conditional = isConditionalBegin(msg);
        return {
            requestId: base64urlEncode(this.env.random(16)),
            op: msg.op,
            tabId: facts.tabId,
            bridgeConnId: conn.id,
            callId: msg.callId,
            origin: facts.origin,
            rpId,
            challengeB64u: opts.challenge,
            clientDataJSON,
            uv: uvOf(opts.userVerification),
            userTimeoutMs: clampTimeout(opts.timeoutMs),
            createUser: isCreate
                ? {
                      userId: (opts as PlainCreateOptions).userId,
                      userName: (opts as PlainCreateOptions).userName,
                      userDisplayName: (opts as PlainCreateOptions).userDisplayName,
                      rpName: (opts as PlainCreateOptions).rpName,
                      credProps: (opts as PlainCreateOptions).credProps
                  }
                : null,
            excludeIds: isCreate ? (opts as PlainCreateOptions).excludeIds : [],
            allowIds: isCreate ? [] : (opts as PlainGetOptions).allowIds,
            excludedHit: false,
            databases: [],
            candidates: [],
            state: PasskeyState.Preparing,
            createdAt: now,
            expiresAt: now + (conditional ? CONDITIONAL_CAP_MS : LIFETIME_MS),
            dialogTokenHash: null,
            surface: null,
            dialogWindowId: null,
            overrideTabId: null,
            dialogPort: null,
            armedAt: null,
            rendered: false,
            lastAlive: now,
            conditional,
            clickFrameId: null,
            passwordsAvailable: false,
            offerShown: false,
            upgrade: false
        };
    }

    // Looks up credentials and databases within one budget, then asks the bridge to claim the call (F-05).
    private async prepareAndClaim(req: PasskeyRequest, conn: Conn, deadline: number): Promise<void> {
        const found = await this.lookup(req, deadline - this.env.now());
        if (req.state !== PasskeyState.Preparing) return;
        if (!found) return void this.terminate(req, PasskeyState.FellThrough, "fallthrough");
        const claimed = await this.claim(req, conn);
        if (claimed) await this.openDialog(req);
    }

    private withDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof NO_REPLY> {
        return new Promise(resolve => {
            const cancel = this.env.schedule(Math.max(0, ms), () => resolve(NO_REPLY));
            work.then(
                value => {
                    cancel();
                    resolve(value);
                },
                () => {
                    cancel();
                    resolve(NO_REPLY);
                }
            );
        });
    }

    // Stores the candidates (get) or databases (create) and their session objects (SI-26). Returns false
    // when there is nothing Kee can do, so the call falls through.
    private async lookup(req: PasskeyRequest, ms: number): Promise<boolean> {
        const sessions = this.env.sessions();
        if (sessions.length === 0) return false;
        const ids = req.op === Op.Create ? req.excludeIds : req.allowIds;
        const findWork = findPasskeysRpc(this.env.rpcSend, sessions, {
            rpId: req.rpId,
            origin: req.origin,
            credentialIds: ids.length > 0 ? ids : null,
            dbFileName: null
        });
        // F2: the entries that could take a passkey are asked for at the same time, within the same deadline.
        // Their failure only means there are no such entries; it never decides the request.
        const existingWork = req.op === Op.Create ? this.withDeadline(this.safely(() => this.env.existingEntryCandidates(req.origin)), ms) : null;
        const found = await this.withDeadline(findWork, ms);
        const existing = existingWork === null ? [] : await existingWork;
        if (found === NO_REPLY || !found.ok) return false;
        const passkeys = found.value.passkeys.filter(p => p.info.rpId === req.rpId);
        if (req.op === Op.Create) {
            req.excludedHit = passkeys.some(p => req.excludeIds.some(x => sameCredentialId(x, p.info.credentialId)));
            const databases = found.value.databases.filter(d => d.info.canCreate);
            if (databases.length === 0 && !req.excludedHit) return false;
            req.databases = databases.map((d, index) => ({ index, name: d.info.dbName }));
            const sources = existing === NO_REPLY ? [] : existing;
            this.held.set(req.requestId, { passkeys: [], databases, create: this.buildCreate(req, databases, sources) });
            return true;
        }
        // V2-C2: only algorithms the extension can verify are offered; anything else falls through like a missing passkey.
        const usable = passkeys.filter(p => SUPPORTED_ALGORITHMS.includes(p.info.alg));
        const matches = usable.filter(p => req.allowIds.length === 0 || req.allowIds.some(x => sameCredentialId(x, p.info.credentialId)));
        if (matches.length === 0) return false;
        req.candidates = matches.map((p, index) => candidateInfo(p, index));
        this.held.set(req.requestId, { passkeys: matches, databases: [], create: null });
        return true;
    }

    // The create context: the creatable databases with their groups, and the existing entries that belong to
    // one of those databases in the same session (F2). Ranking and limits are in existingCandidates.ts.
    private buildCreate(req: PasskeyRequest, databases: TaggedDatabase[], sources: ExistingSource[]): CreateView {
        const userName = req.createUser?.userName ?? "";
        const inputs: CreateDatabaseInput[] = databases.map(d => ({
            dbFileName: d.info.dbFileName,
            name: d.info.dbName,
            groups: this.guarded(() => this.env.groupsFor(d.info.dbFileName), [])
        }));
        const usable = sources.flatMap(src => {
            const dbIndex = databases.findIndex(d => d.session === src.session && d.info.dbFileName === src.dbFileName);
            return dbIndex < 0 ? [] : [{ entryUuid: src.entryUuid, title: src.title, username: src.username, dbFileName: src.dbFileName, dbIndex }];
        });
        const flow = this.guarded(() => this.env.flowEntry(req.tabId, req.origin), undefined);
        return buildCreateView({
            databases: inputs,
            existing: rankExisting(usable, flow, userName),
            userName,
            mruGroupFor: dbFileName => this.env.settings().mruGroup[dbFileName]
        });
    }

    // Runs an env call that must not break the request: a synchronous throw or a rejection is the fallback.
    private guarded<T>(fn: () => T, fallback: T): T {
        try {
            return fn();
        } catch {
            return fallback;
        }
    }

    private safely<T>(fn: () => Promise<T>): Promise<T> {
        return new Promise<T>(resolve => resolve(fn()));
    }

    // Sends `claim` and waits for the bridge's answer (9.6). A silent bridge leaves the call to the bridge's
    // own deadline; a late `claimed` is then answered with a reject (F-05).
    private async claim(req: PasskeyRequest, conn: Conn): Promise<boolean> {
        const key = keyOf(conn.id, req.callId);
        this.sendBridge(conn.id, { kind: BridgeKind.Claim, callId: req.callId });
        const reply = await this.awaitReply(key, [BridgeKind.Claimed, BridgeKind.Refused], CLAIM_WAIT_MS);
        if (reply?.kind === BridgeKind.Claimed && req.state === PasskeyState.Preparing) return true;
        if (reply === null) this.lateClaims.add(key);
        this.terminate(req, PasskeyState.Aborted, null);
        return false;
    }

    // A second call in a tab that already has an active request: the bridge only accepts a reject
    // after it has claimed the call, so claim first (SI-22).
    private async claimAndReject(conn: Conn, callId: number): Promise<void> {
        const key = keyOf(conn.id, callId);
        this.sendBridge(conn.id, { kind: BridgeKind.Claim, callId });
        const reply = await this.awaitReply(key, [BridgeKind.Claimed, BridgeKind.Refused], CLAIM_WAIT_MS);
        if (reply === null) {
            this.lateClaims.add(key);
            return;
        }
        if (reply.kind === BridgeKind.Claimed) this.sendDecision(conn.id, callId, RejectCode.NotAllowed);
    }

    // ---- consent window ----------------------------------------------------------------------

    private async openDialog(req: PasskeyRequest): Promise<void> {
        const tokenBytes = this.env.random(16);
        const token = base64urlEncode(tokenBytes);
        const hash = base64urlEncode(await this.env.digest(tokenBytes));
        if (!advance(req, req.conditional ? PasskeyState.Offered : PasskeyState.Preparing, PasskeyState.AwaitingUser)) return;
        req.dialogTokenHash = hash;
        const shown = await this.showConsent(req, token);
        if (shown === null) return void this.consentNotShown(req);
        if (req.state !== PasskeyState.AwaitingUser) {
            await closeConsentWindow(this.env.windows, shown.windowId);
            return;
        }
        req.dialogWindowId = shown.windowId;
        this.persist();
        this.startDialogTimers(req);
    }

    // Shows the consent page: in the toolbar popup of the request's tab when the browser allows it, otherwise
    // in a popup window (PASSKEYS_V2 4.1). Returns the window id (null for the popup), or null when neither shows.
    private async showConsent(req: PasskeyRequest, token: string): Promise<{ windowId: number | null } | null> {
        const tabWindowId = this.conns.get(req.bridgeConnId)?.port.sender?.tab?.windowId;
        if (req.state !== PasskeyState.AwaitingUser) return null;
        if (typeof tabWindowId === "number" && (await this.openPopupSurface(req, `${this.env.dialogPath}#t=${token}`, tabWindowId))) {
            return { windowId: null };
        }
        if (req.state !== PasskeyState.AwaitingUser) return null;
        try {
            const windowId = await openConsentWindow(this.env.windows, `${this.env.dialogUrl}#t=${token}`);
            req.surface = "window";
            return { windowId };
        } catch {
            return null;
        }
    }

    // Overrides the toolbar popup of the request's tab with the consent page and opens it. The override is
    // recorded before the browser is asked, so a worker that stops in between still undoes it (SI-23). False
    // when the popup could not be shown; the override is then undone at once.
    private async openPopupSurface(req: PasskeyRequest, popup: string, windowId: number): Promise<boolean> {
        req.overrideTabId = req.tabId;
        req.surface = "popup";
        try {
            await this.persistNow();
            // The request may have ended while the record was saved. Then nothing is overridden, and the
            // setPopup below is never sent after the restore that the end of the request sent.
            if (req.overrideTabId !== req.tabId) return false;
            await this.env.action.setPopup({ tabId: req.tabId, popup });
            await this.env.action.openPopup({ windowId });
            return true;
        } catch {
            this.env.log("warn", "the consent popup could not be shown; using a window instead");
            req.surface = null;
            await this.restoreOverride(req);
            return false;
        }
    }

    // The consent surface could not be shown, or was not rendered in time. A modal request falls through to the
    // browser's own UI; a conditional one goes back to listening (F3).
    private consentNotShown(req: PasskeyRequest): void {
        if (req.conditional) void this.returnToOffered(req);
        else void this.refocusThenFallThrough(req);
    }

    private startDialogTimers(req: PasskeyRequest): void {
        this.addDialogTimer(req.requestId, RENDER_DEADLINE_MS, () => {
            if (req.state === PasskeyState.AwaitingUser && !req.rendered) this.consentNotShown(req);
        });
        this.addDialogTimer(req.requestId, req.userTimeoutMs, () => this.userGaveUp(req));
        // A conditional request's lifetime is its cap, which was set when it began.
        if (!req.conditional) {
            this.addDialogTimer(req.requestId, Math.max(0, req.expiresAt - this.env.now()), () =>
                this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed)
            );
        }
        this.watchDialog(req);
    }

    private watchDialog(req: PasskeyRequest): void {
        this.addDialogTimer(req.requestId, DIALOG_CHECK_MS, () => {
            if (isTerminal(req.state)) return;
            if (req.dialogPort !== null && this.env.now() - req.lastAlive > DIALOG_SILENCE_MS) {
                this.userGaveUp(req);
                return;
            }
            this.watchDialog(req);
        });
    }

    private userGaveUp(req: PasskeyRequest): void {
        if (req.state !== PasskeyState.AwaitingUser && req.state !== PasskeyState.Failed) return;
        if (req.conditional) return void this.returnToOffered(req);
        this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
    }

    private requestForDialogPort(port: PortLike): PasskeyRequest | undefined {
        return Array.from(this.requests.values()).find(r => r.dialogPort === port);
    }

    private expectation(req: PasskeyRequest): ConsentSurfaceExpectation {
        let surface: ConsentSurface | null = null;
        if (req.surface === "popup") surface = { kind: "popup" };
        else if (req.surface === "window" && req.dialogWindowId !== null) surface = { kind: "window", windowId: req.dialogWindowId };
        return { runtimeId: this.env.runtimeId, pageUrl: this.env.dialogUrl, surface };
    }

    // The consent page went away: its window was closed, its popup closed (the user clicked elsewhere), or its
    // port dropped. Before the user decides this counts as Cancel (F-01, SI-8). After the decision the outcome
    // is already on its way, so only the page is forgotten.
    private consentGone(req: PasskeyRequest, surface: "popup" | "window"): void {
        req.dialogPort = null;
        if (req.state !== PasskeyState.AwaitingUser && req.state !== PasskeyState.Failed) {
            this.persist();
            return;
        }
        this.env.log("debug", `passkey consent ${surface} closed for ${req.rpId}`);
        if (req.conditional) return void this.returnToOffered(req);
        this.limiter.noteDecline(req.origin, this.env.now());
        this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
    }

    private onDialogDisconnect(port: PortLike): void {
        const req = this.requestForDialogPort(port);
        if (!req) return;
        this.consentGone(req, req.surface === "popup" ? "popup" : "window");
    }

    private onDialogMessage(port: PortLike, raw: unknown): void {
        const msg = parseDialogToBackground(raw);
        if (!msg) return;
        if (msg.kind === DialogKind.Hello) {
            void this.onHello(port, msg.token);
            return;
        }
        const req = this.requestForDialogPort(port);
        if (!req || isTerminal(req.state)) return;
        req.lastAlive = this.env.now();
        switch (msg.kind) {
            case DialogKind.Rendered:
                req.rendered = true;
                return;
            case DialogKind.Armed:
                req.armedAt = this.env.now();
                return;
            case DialogKind.Disarmed:
                req.armedAt = null;
                return;
            case DialogKind.Decide:
                this.onDecide(req, port, msg);
                return;
            default:
                return;
        }
    }

    // The consent window presents its one-time token. The first matching hello binds the port (SI-7).
    private async onHello(port: PortLike, token: string): Promise<void> {
        const bytes = base64urlDecode(token, 16, 16);
        if (!bytes) return;
        const hash = base64urlEncode(await this.env.digest(bytes));
        const requests = Array.from(this.requests.values());
        const req = requests.find(r => r.state === PasskeyState.AwaitingUser && r.dialogTokenHash === hash && r.dialogPort === null);
        // A page whose request already ended (for example while its popup was opening) holds a token that no
        // request has any more. It is told the request is over, so it closes. A token of a live request that is
        // bound elsewhere gets nothing (SI-7).
        if (!req) {
            if (!requests.some(r => r.dialogTokenHash === hash)) this.sendDialog(port, { kind: DialogKind.State, phase: DialogPhase.Closed });
            return;
        }
        if (!isConsentSurfaceSender(port.sender, this.expectation(req))) return;
        req.dialogPort = port;
        req.lastAlive = this.env.now();
        // The page is up, so the tab's own toolbar popup is no longer needed as an override.
        void this.restoreOverride(req);
        this.sendDialog(port, dialogContextFor(req, this.held.get(req.requestId)?.create ?? undefined));
    }

    private sendDialog(port: PortLike, message: BackgroundToDialog): void {
        const valid = parseBackgroundToDialog(message);
        if (valid) this.rawPost(port, valid);
    }

    private onDecide(req: PasskeyRequest, port: PortLike, msg: DecideMessage): void {
        if (!isConsentSurfaceSender(port.sender, this.expectation(req))) return;
        // A conditional request (F3) never ends on a decline: it goes back to listening.
        if (msg.action === DialogAction.Cancel) {
            if (req.conditional) return void this.returnToOffered(req);
            if (req.state === PasskeyState.AwaitingUser) this.limiter.noteDecline(req.origin, this.env.now());
            this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
            return;
        }
        if (msg.action === DialogAction.UseBrowser) {
            if (req.conditional) return void this.returnToOffered(req);
            if (req.state === PasskeyState.AwaitingUser || req.state === PasskeyState.Failed) void this.refocusThenFallThrough(req);
            return;
        }
        if (msg.action === DialogAction.ShowPasswords) {
            if (req.conditional && req.passwordsAvailable && req.clickFrameId !== null) void this.showPasswords(req, req.clickFrameId);
            return;
        }
        this.onApprove(req, port, msg);
    }

    private onApprove(req: PasskeyRequest, port: PortLike, msg: DecideMessage): void {
        const failure = approvalGateFailure({
            state: req.state,
            boundPortIsSender: req.dialogPort === port,
            senderIsConsentWindow: isConsentSurfaceSender(port.sender, this.expectation(req)),
            trusted: msg.trusted,
            focused: msg.focused,
            armedAt: req.armedAt,
            now: this.env.now(),
            bridgeConnected: this.conns.has(req.bridgeConnId)
        });
        if (failure !== null) return;
        if (req.excludedHit) return void this.terminate(req, PasskeyState.Aborted, RejectCode.InvalidState);
        if (req.op === Op.Create) {
            const choice = this.createChoice(req, msg.selection);
            if (choice === null || !this.startSigning(req)) return;
            void this.doCreate(req, choice);
            return;
        }
        const index = this.selectionIndex(req, msg.selection);
        if (index === null || !this.startSigning(req)) return;
        void this.doGet(req, index);
    }

    // Moves an approved request into signing. False when the request was not awaiting the user.
    private startSigning(req: PasskeyRequest): boolean {
        if (!advance(req, PasskeyState.AwaitingUser, PasskeyState.Approved)) return false;
        advance(req, PasskeyState.Approved, PasskeyState.Signing);
        this.persist();
        this.sendDialogState(req, DialogPhase.Signing);
        return true;
    }

    // Only indices into the lists the background supplied are accepted (SI-3). Anything else refuses the
    // approval, which then has no effect and can be repeated.
    private selectionIndex(req: PasskeyRequest, selection: DecideMessage["selection"]): number | null {
        const index = selection?.candidateIndex ?? (req.candidates.length === 1 ? 0 : undefined);
        return isIndexIn(index, req.candidates.length) ? index : null;
    }

    // The create target for an approval (F2). An existing entry is chosen by its index in the list that was
    // sent. A new entry is chosen by database index, and optionally by a group index that must belong to
    // that same database. Without a group index the database's default group is used.
    private createChoice(req: PasskeyRequest, selection: DecideMessage["selection"]): CreateChoice | null {
        const held = this.held.get(req.requestId);
        const view = held?.create;
        if (!held || !view) return null;
        if (selection?.mode === SelectionMode.Existing) {
            const index = selection.existingIndex;
            if (!isIndexIn(index, view.existingTargets.length)) return null;
            const existing = view.existingTargets[index];
            const target = held.databases[existing.dbIndex];
            return target ? { target, existingEntryUuid: existing.entryUuid, parentGroupUuid: null, explicitGroup: null } : null;
        }
        const dbIndex = selection?.dbIndex ?? (held.databases.length === 1 ? 0 : undefined);
        if (!isIndexIn(dbIndex, held.databases.length)) return null;
        let parentGroupUuid = view.defaultParentUuid[dbIndex] ?? null;
        let explicitGroup: string | null = null;
        if (selection?.groupIndex !== undefined) {
            if (!isIndexIn(selection.groupIndex, view.groupTargets.length)) return null;
            const group = view.groupTargets[selection.groupIndex];
            if (group.dbIndex !== dbIndex) return null;
            parentGroupUuid = group.uuid;
            explicitGroup = group.uuid;
        }
        return { target: held.databases[dbIndex], existingEntryUuid: null, parentGroupUuid, explicitGroup };
    }

    // ---- signing -----------------------------------------------------------------------------

    private async doCreate(req: PasskeyRequest, choice: CreateChoice): Promise<void> {
        const target = choice.target;
        if (!req.createUser) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        const payload: CreatePasskeyRequest = {
            requestId: req.requestId,
            dbFileName: target.info.dbFileName,
            parentGroupUuid: choice.parentGroupUuid,
            existingEntryUuid: choice.existingEntryUuid,
            rpId: req.rpId,
            rpName: req.createUser.rpName,
            userHandle: req.createUser.userId,
            userName: req.createUser.userName,
            userDisplayName: req.createUser.userDisplayName,
            origin: req.origin,
            challenge: req.challengeB64u,
            clientDataJson: req.clientDataJSON,
            excludeCredentialIds: req.excludeIds,
            uv: req.uv
        };
        const reply = await this.withDeadline(createPasskeyRpc(this.env.rpcSend, target.session, payload), SIGN_TIMEOUT_MS);
        if (reply === NO_REPLY) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        if ("code" in reply) return this.failAfterApproval(req, reply.code);
        const verified = await verifyCreateResult(reply.value, req.rpId, this.env.digest);
        if (!verified) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        this.complete(req, this.createdMessage(req, verified, reply.value.credentialId));
        // Only a verified, delivered create of a new entry in a group the user chose changes the preference (F2).
        if (req.state === PasskeyState.Completed && choice.explicitGroup !== null) {
            this.env.rememberMruGroup(target.info.dbFileName, choice.explicitGroup);
        }
    }

    private async doGet(req: PasskeyRequest, index: number): Promise<void> {
        const held = this.held.get(req.requestId);
        const target = held?.passkeys[index];
        if (!target) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        const payload: GetPasskeyAssertionRequest = {
            requestId: req.requestId,
            dbFileName: target.info.dbFileName,
            entryUuid: target.info.entryUuid,
            credentialId: target.info.credentialId,
            rpId: req.rpId,
            origin: req.origin,
            challenge: req.challengeB64u,
            clientDataJson: req.clientDataJSON,
            uv: req.uv,
            includeUserHandle: req.allowIds.length === 0
        };
        const reply = await this.withDeadline(getPasskeyAssertionRpc(this.env.rpcSend, target.session, payload), SIGN_TIMEOUT_MS);
        if (reply === NO_REPLY) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        if ("code" in reply) return this.failAfterApproval(req, reply.code);
        const expected = base64urlDecode(target.info.credentialId, 1, 1023);
        const verified = expected
            ? await verifyAssertResult(reply.value, req.rpId, expected, this.env.digest, req.clientDataJSON, this.env.verifyEs256)
            : null;
        if (verified === SIGNATURE_INVALID) return this.failAfterApproval(req, PasskeyErrorCode.SignatureInvalid);
        if (!verified) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        this.complete(req, {
            kind: BridgeKind.Result,
            callId: req.callId,
            d: Decided.Asserted,
            id: target.info.credentialId,
            rawId: target.info.credentialId,
            clientDataJSON: encodeBase64url(req.clientDataJSON),
            authenticatorData: verified.authenticatorData,
            signature: verified.signature,
            userHandle: verified.userHandle
        });
    }

    // Delivers the result to the bridge once. Only a request still in `signing` may complete (SI-24).
    private complete(req: PasskeyRequest, message: BackgroundToIsolated): void {
        if (req.state !== PasskeyState.Signing) return;
        if (!parseBackgroundToIsolated(message)) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        advance(req, PasskeyState.Signing, PasskeyState.Completed);
        this.retire(req);
        this.env.log("debug", `passkey ${req.op} completed for ${req.rpId}`);
        this.sendBridge(req.bridgeConnId, message);
    }

    // After approval, a failure is shown in the consent window, never silently (9.2).
    private failAfterApproval(req: PasskeyRequest, code: PasskeyErrorCode): void {
        if (!advance(req, PasskeyState.Signing, PasskeyState.Failed)) return;
        this.env.log("debug", `passkey ${req.op} failed for ${req.rpId}: ${code}`);
        this.sendDialogState(req, DialogPhase.Error, code);
        // After the error has been shown for a while, a modal request is rejected. A conditional one goes back to listening (F3).
        this.addDialogTimer(req.requestId, ERROR_AUTO_REJECT_MS, () => {
            if (req.conditional) void this.returnToOffered(req);
            else this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        });
        this.persist();
    }

    private sendDialogState(req: PasskeyRequest, phase: DialogPhase, errorCode?: string): void {
        if (!req.dialogPort) return;
        const message = errorCode === undefined ? { kind: DialogKind.State, phase } : { kind: DialogKind.State, phase, errorCode };
        const valid = parseBackgroundToDialog(message);
        if (valid) this.rawPost(req.dialogPort as PortLike, valid);
    }

    // ---- fall-through after the window was shown (F-13) ------------------------------------

    private async refocusThenFallThrough(req: PasskeyRequest): Promise<void> {
        const conn = this.conns.get(req.bridgeConnId);
        if (!this.terminate(req, PasskeyState.FellThrough, null) || !conn) return;
        const windowId = conn.port.sender?.tab?.windowId ?? null;
        await refocusOriginatingTab(this.env.windows, this.env.tabs, req.tabId, windowId);
        this.sendBridge(conn.id, { kind: BridgeKind.QueryFocus, callId: req.callId });
        const reply = await this.awaitReply(keyOf(conn.id, req.callId), [BridgeKind.FocusState], FOCUS_WAIT_MS);
        const focused = reply !== null && reply.kind === BridgeKind.FocusState && reply.focused;
        this.sendDecision(conn.id, req.callId, focused ? "fallthrough" : RejectCode.NotAllowed);
    }

    // ---- conditional requests (F3) -----------------------------------------------------------

    // Asks Kee which credentials match a request that is Preparing or Offered. The answer replaces the candidates only
    // when it is the newest lookup, and the request is still listening (never while a consent shows a list).
    private async lookupOffer(req: PasskeyRequest, ms: number): Promise<void> {
        const seq = (this.offerSeq.get(req.requestId) ?? 0) + 1;
        this.offerSeq.set(req.requestId, seq);
        const matches = await this.findOfferMatches(req, ms);
        if (this.offerSeq.get(req.requestId) !== seq) return;
        if (req.state !== PasskeyState.Preparing && req.state !== PasskeyState.Offered) return;
        if (matches === null) return;
        req.candidates = matches.map((p, index) => candidateInfo(p, index));
        this.held.set(req.requestId, { passkeys: matches, databases: [], create: null });
    }

    // The matching passkeys, or null when the lookup gave no answer (the candidates then stay as they were).
    private async findOfferMatches(req: PasskeyRequest, ms: number): Promise<TaggedPasskey[] | null> {
        const sessions = this.env.sessions();
        if (sessions.length === 0) return [];
        const found = await this.withDeadline(
            findPasskeysRpc(this.env.rpcSend, sessions, {
                rpId: req.rpId,
                origin: req.origin,
                credentialIds: req.allowIds.length > 0 ? req.allowIds : null,
                dbFileName: null
            }),
            ms
        );
        if (found === NO_REPLY || !found.ok) return null;
        return matchingPasskeys(req, found.value.passkeys);
    }

    // Re-runs the lookup of a request that is still listening (F3).
    private async refreshOffer(req: PasskeyRequest): Promise<void> {
        if (req.state !== PasskeyState.Offered) return;
        await this.lookupOffer(req, PREPARE_BUDGET_MS);
        if (req.state === PasskeyState.Offered) this.syncOffer(req);
    }

    // Called when the open databases change (F3): every request that is listening looks again.
    refreshOffers(): void {
        for (const req of Array.from(this.requests.values())) {
            if (req.conditional && req.state === PasskeyState.Offered) void this.refreshOffer(req);
        }
    }

    // The top frame is told only when availability changes between none and some (F3, SI-13).
    private syncOffer(req: PasskeyRequest): void {
        if (!req.conditional) return;
        const available = req.candidates.length > 0;
        if (available === req.offerShown) return;
        req.offerShown = available;
        this.env.pageOffer(req.tabId, available);
    }

    // A request that ends while the page shows an offer tells the page the offer is gone.
    private clearOffer(req: PasskeyRequest): void {
        if (!req.offerShown) return;
        req.offerShown = false;
        this.env.pageOffer(req.tabId, false);
    }

    // A tab's top frame connected its page port (F3). The bridge runs at document_start but the page script connects
    // only at pageshow, so an offer made before then went nowhere (or to the previous document's port). The current
    // offer is sent again, still only the boolean, and only to a page of the request's own origin.
    onTopFramePageConnected(tabId: number, pageOrigin: string | null): void {
        const req = Array.from(this.requests.values()).find(
            r => r.tabId === tabId && r.conditional && r.state === PasskeyState.Offered && r.offerShown
        );
        if (!req || pageOrigin !== req.origin) return;
        this.env.pageOffer(tabId, true);
    }

    // The user clicked a field icon in a tab (F3). True when a listening request in that tab has a credential to offer:
    // Kee then claims the page's call and opens the consent surface. Called in the click's turn, before any await.
    offeredIconClick(tabId: number, frameId: number, passwordsAvailable: boolean): boolean {
        const req = Array.from(this.requests.values()).find(
            r => r.tabId === tabId && r.conditional && r.state === PasskeyState.Offered && r.candidates.length > 0
        );
        if (!req) return false;
        req.clickFrameId = frameId;
        req.passwordsAvailable = passwordsAvailable;
        void this.claimOffer(req);
        return true;
    }

    // Claims a conditional call with the existing claim protocol. A silent bridge leaves the request listening. A conditional
    // call is never rejected here: when the claim is refused, the call is gone and Kee's side ends with fallthrough.
    private async claimOffer(req: PasskeyRequest): Promise<void> {
        const conn = this.conns.get(req.bridgeConnId);
        if (!conn) return void this.terminate(req, PasskeyState.Aborted, null);
        this.sendBridge(conn.id, { kind: BridgeKind.Claim, callId: req.callId });
        const reply = await this.awaitReply(keyOf(conn.id, req.callId), [BridgeKind.Claimed, BridgeKind.Refused], CLAIM_WAIT_MS);
        if (req.state !== PasskeyState.Offered || reply === null) return;
        if (reply.kind === BridgeKind.Refused) return void this.terminate(req, PasskeyState.Aborted, "fallthrough");
        await this.openDialog(req);
    }

    // "Show passwords" (F3): the request goes back to listening, the consent closes, and the frame's password matches open.
    private async showPasswords(req: PasskeyRequest, frameId: number): Promise<void> {
        const restored = this.returnToOffered(req);
        if (restored === null) return;
        await restored;
        this.env.showPasswordMatches(req.tabId, frameId);
    }

    // A conditional request whose consent went away without an approval (cancel, close, use browser, show passwords,
    // or an error that was shown) goes back to listening (F3). Returns when the popup override is restored, or null
    // when the request was not in a state that has a consent to end.
    private returnToOffered(req: PasskeyRequest): Promise<void> | null {
        if (!req.conditional) return null;
        const from = req.state;
        if (from !== PasskeyState.AwaitingUser && from !== PasskeyState.Failed) return null;
        if (!advance(req, from, PasskeyState.Offered)) return null;
        req.dialogTokenHash = null;
        const restored = this.releaseConsent(req);
        this.persist();
        this.syncOffer(req);
        void this.refreshOffer(req);
        return restored;
    }

    // Every listening conditional request in a tab ends with fallthrough (the page started a call that replaces it).
    private endOffersInTab(tabId: number): void {
        for (const req of Array.from(this.requests.values())) {
            if (req.tabId === tabId && req.conditional && req.state === PasskeyState.Offered) {
                this.terminate(req, PasskeyState.Aborted, "fallthrough");
            }
        }
    }

    // ---- automatic upgrades (F4) ---------------------------------------------------------------

    // A create with mediation "conditional" (F4). No consent surface is shown and nothing waits for the user. Kee is not
    // involved (fallthrough) unless the setting is on and Kee filled an entry in this tab for this site; then every rule
    // must hold, and when one does not the call is rejected with NotAllowedError (the coordinator's decision).
    private async onAutoUpgradeBegin(conn: Conn, msg: BeginMessage, facts: SenderFacts): Promise<void> {
        const now = this.env.now();
        const settings = this.env.settings();
        const filled = settings.enabled && settings.autoUpgrade ? this.env.filledEntry(facts.tabId, facts.origin) : undefined;
        if (!filled || settings.siteDisabled(facts.origin) || !this.env.appReady()) return this.sendDecision(conn.id, msg.callId, "fallthrough");
        if (!hintsAgree(facts.origin, msg.hints) || !tabIsForegroundAndFocused(conn.port.sender, msg.hints)) {
            return this.sendDecision(conn.id, msg.callId, "fallthrough");
        }
        if (!this.limiter.allowBegin(facts.tabId, facts.origin, now) || this.limiter.isSuppressed(facts.origin, now)) {
            return this.sendDecision(conn.id, msg.callId, "fallthrough");
        }
        // From here Kee is involved, so a failing rule rejects. Without a usable RP ID or options it can only reject.
        const opts = msg.opts as PlainCreateOptions;
        const rp = validateRpId(new URL(facts.origin), opts.rpIdRequested, this.env.psl);
        const req = "rpId" in rp && createOptionsSupported(opts) ? this.newRequest(conn, msg, facts, rp.rpId, now) : null;
        if (!req) return this.claimAndReject(conn, msg.callId);
        req.upgrade = true;
        this.requests.set(req.requestId, req);
        this.persist();
        await this.runUpgrade(req, conn, opts, filled, now);
    }

    // The rules that need the databases, then the claim, the attempt record and the create (F4).
    private async runUpgrade(req: PasskeyRequest, conn: Conn, opts: PlainCreateOptions, filled: FlowEntryRef, now: number): Promise<void> {
        const entry = await this.upgradeEntry(req, opts, filled, now);
        if (!entry) return void (await this.rejectUpgrade(req, conn));
        // The claim comes before any write, so the call is Kee's and no deadline applies to the RPC.
        if (!(await this.claim(req, conn))) return;
        const key = attemptKey(entry.entryUuid, req.rpId);
        if (!(await this.takeAttempt(key))) return void this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        if (!advanceUpgrade(req)) return;
        this.persist();
        await this.createUpgrade(req, entry);
    }

    // The entry Kee filled must be one of the entries that can take a passkey (no passkey yet, in a database its session
    // serves). Its username must match the page's user name, its database must accept creates, and no credential the page
    // excludes may exist for this site. Null when any rule fails or the lookups give no answer in time.
    private async upgradeEntry(req: PasskeyRequest, opts: PlainCreateOptions, filled: FlowEntryRef, now: number): Promise<ExistingSource & { target: TaggedDatabase } | null> {
        const deadline = now + UPGRADE_LOOKUP_MS;
        const sources = await this.withDeadline(this.safely(() => this.env.existingEntryCandidates(req.origin)), deadline - this.env.now());
        if (sources === NO_REPLY) return null;
        const entry = sources.find(e => e.entryUuid === filled.uuid && e.dbFileName === filled.dbFileName);
        if (!entry || !usernameRuleHolds(entry.username, opts.userName, true)) return null;
        const found = await this.withDeadline(
            findPasskeysRpc(this.env.rpcSend, this.env.sessions(), {
                rpId: req.rpId,
                origin: req.origin,
                credentialIds: req.excludeIds.length > 0 ? req.excludeIds : null,
                dbFileName: null
            }),
            deadline - this.env.now()
        );
        if (found === NO_REPLY || !found.ok) return null;
        const excluded = found.value.passkeys.some(
            p => p.info.rpId === req.rpId && req.excludeIds.some(x => sameCredentialId(x, p.info.credentialId))
        );
        if (excluded) return null;
        const target = found.value.databases.find(d => d.info.canCreate && d.session === entry.session && d.info.dbFileName === entry.dbFileName);
        return target ? { ...entry, target } : null;
    }

    // Ends an unclaimed upgrade with NotAllowedError. The call is claimed first, because the bridge accepts a reject only
    // for a claimed call.
    private async rejectUpgrade(req: PasskeyRequest, conn: Conn): Promise<void> {
        if (await this.claim(req, conn)) this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
    }

    // Reads and writes the attempt record for one (entry, RP ID) pair. True only when this call may create. The record is
    // written before the RPC, so a worker restart cannot make a second attempt within 24 hours. An in-flight guard covers
    // the window between the read and the write.
    private async takeAttempt(key: string): Promise<boolean> {
        if (this.upgradeInFlight.has(key)) return false;
        this.upgradeInFlight.add(key);
        try {
            const stored = await this.env.storage.get(UPGRADE_ATTEMPTS_KEY);
            const attempts = readAttempts(stored[UPGRADE_ATTEMPTS_KEY]);
            const now = this.env.now();
            if (attemptRecorded(attempts, key, now)) return false;
            await this.env.storage.set({ [UPGRADE_ATTEMPTS_KEY]: withAttempt(attempts, key, now) });
            return true;
        } catch {
            this.env.log("warn", "the passkey upgrade attempt could not be recorded");
            return false;
        } finally {
            this.upgradeInFlight.delete(key);
        }
    }

    // The create itself: CreatePasskey with mediation "conditional" and the entry's session (F-10), then the same
    // verification as a modal create, except that UP is unset (only for this request, see verifyCreateResult).
    private async createUpgrade(req: PasskeyRequest, entry: ExistingSource & { target: TaggedDatabase }): Promise<void> {
        if (!req.createUser) return void this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        const payload: CreatePasskeyRequest = {
            requestId: req.requestId,
            dbFileName: entry.dbFileName,
            parentGroupUuid: null,
            existingEntryUuid: entry.entryUuid,
            rpId: req.rpId,
            rpName: req.createUser.rpName,
            userHandle: req.createUser.userId,
            userName: req.createUser.userName,
            userDisplayName: req.createUser.userDisplayName,
            origin: req.origin,
            challenge: req.challengeB64u,
            clientDataJson: req.clientDataJSON,
            excludeCredentialIds: req.excludeIds,
            uv: req.uv,
            mediation: "conditional"
        };
        const reply = await this.withDeadline(createPasskeyRpc(this.env.rpcSend, entry.session, payload), SIGN_TIMEOUT_MS);
        if (reply === NO_REPLY || "code" in reply) {
            this.env.log("warn", `passkey upgrade for ${req.rpId} was refused`);
            return void this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        }
        // The server must say it wrote the entry Kee asked for; anything else is not reported as an upgrade.
        if (reply.value.entryUuid !== entry.entryUuid || reply.value.dbFileName !== entry.dbFileName) {
            return void this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        }
        const verified = await verifyCreateResult(reply.value, req.rpId, this.env.digest, true);
        if (!verified) return void this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
        const notice: UpgradeNotice = {
            rpId: req.rpId,
            title: sanitizeTitle(entry.title),
            entryUuid: entry.entryUuid,
            dbFileName: entry.dbFileName,
            credentialId: reply.value.credentialId
        };
        // The passkey exists on the server now, so the notice is given even if the page has gone away meanwhile.
        await this.announceUpgrade(notice);
        this.complete(req, this.createdMessage(req, verified, reply.value.credentialId));
    }

    // Stores the notice for the popup (one record, replaced by the next upgrade) and tells the user with a notification.
    private async announceUpgrade(notice: UpgradeNotice): Promise<void> {
        try {
            await this.env.storage.set({ [UPGRADE_NOTICE_KEY]: { ...notice, at: this.env.now() } });
        } catch {
            this.env.log("warn", "the passkey upgrade notice could not be saved");
        }
        this.env.notifyUpgrade(notice.rpId, notice.title);
    }

    // The notice of the last upgrade, for the toolbar popup. It is handed out once; a stale one is dropped. Never throws.
    async takeUpgradeNotice(): Promise<UpgradeNotice | null> {
        let stored: Record<string, unknown>;
        try {
            stored = await this.env.storage.get(UPGRADE_NOTICE_KEY);
        } catch {
            return null;
        }
        const value = stored[UPGRADE_NOTICE_KEY];
        if (value === undefined || value === null) return null;
        try {
            await this.env.storage.set({ [UPGRADE_NOTICE_KEY]: null });
        } catch {
            this.env.log("warn", "the passkey upgrade notice could not be cleared");
        }
        if (!noticeFresh(value, this.env.now())) return null;
        return { rpId: value.rpId, title: value.title, entryUuid: value.entryUuid, dbFileName: value.dbFileName, credentialId: value.credentialId };
    }

    // The created-credential message for the bridge. Shared by a modal create and an upgrade.
    private createdMessage(req: PasskeyRequest, verified: VerifiedCreate, credentialId: string): BackgroundToIsolated {
        return {
            kind: BridgeKind.Result,
            callId: req.callId,
            d: Decided.Created,
            id: credentialId,
            rawId: credentialId,
            clientDataJSON: encodeBase64url(req.clientDataJSON),
            attestationObject: verified.attestationObject,
            transports: ["internal"],
            publicKey: verified.publicKey,
            publicKeyAlgorithm: ES256,
            authenticatorData: verified.authenticatorData,
            credProps: req.createUser?.credProps ? { rk: true } : null
        };
    }

    // ---- bookkeeping -------------------------------------------------------------------------

    // Moves the request to a terminal state and releases everything it holds. Returns false when it was
    // already terminal, so every outcome happens at most once.
    private terminate(req: PasskeyRequest, to: PasskeyState.Aborted | PasskeyState.FellThrough, outcome: Outcome | null): boolean {
        if (isTerminal(req.state)) return false;
        const from = req.state;
        if (!advance(req, from, to)) return false;
        // An upgrade (F4) that ends while signing says nothing about a possible save: the page's call was never a modal create.
        if (from === PasskeyState.Signing && req.op === Op.Create && !req.upgrade) this.env.notifyPossibleSave(req.rpId);
        this.retire(req);
        // A conditional call is never rejected (F3): whatever ends it, the page gets fallthrough at most.
        const decision = req.conditional && outcome !== null ? "fallthrough" : outcome;
        if (decision !== null) this.sendDecision(req.bridgeConnId, req.callId, decision);
        return true;
    }

    // Releases everything the request holds. The consent page is told the request is over, so it closes itself
    // (a popup cannot be closed from here), and a toolbar popup override is undone.
    private retire(req: PasskeyRequest): void {
        this.clearTimers(req.requestId);
        this.waiters.delete(keyOf(req.bridgeConnId, req.callId));
        this.requests.delete(req.requestId);
        this.held.delete(req.requestId);
        this.offerSeq.delete(req.requestId);
        this.clearOffer(req);
        void this.releaseConsent(req);
        this.persist();
    }

    // Ends the consent surface of a request: its timers, its page (told the request is closed, so it closes itself),
    // its window, and any toolbar popup override. Returns when the override is restored.
    private releaseConsent(req: PasskeyRequest): Promise<void> {
        this.clearDialogTimers(req.requestId);
        this.sendDialogState(req, DialogPhase.Closed);
        const windowId = req.dialogWindowId;
        req.dialogWindowId = null;
        req.dialogPort = null;
        req.surface = null;
        void closeConsentWindow(this.env.windows, windowId);
        return this.restoreOverride(req);
    }

    // Puts the default toolbar popup back on the tab the request overrode. Idempotent.
    private async restoreOverride(req: PasskeyRequest): Promise<void> {
        const tabId = req.overrideTabId;
        if (tabId === null) return;
        req.overrideTabId = null;
        this.persist();
        await this.restoreDefaultPopup(tabId);
    }

    private async restoreDefaultPopup(tabId: number): Promise<void> {
        try {
            await this.env.action.setPopup({ tabId, popup: this.env.defaultPopup });
        } catch {
            // The tab may have closed; nothing else depends on it.
            this.env.log("warn", "the toolbar popup of a tab could not be restored");
        }
    }

    private addTimer(requestId: string, ms: number, run: () => void): void {
        const cancel = this.env.schedule(ms, run);
        const list = this.timers.get(requestId) ?? [];
        list.push(cancel);
        this.timers.set(requestId, list);
    }

    // Timers of the consent surface (render deadline, user timeout, silence watch, error auto-reject). A conditional
    // request stops them when its consent ends, without ending the request.
    private addDialogTimer(requestId: string, ms: number, run: () => void): void {
        this.addTimer(dialogKey(requestId), ms, run);
    }

    private clearDialogTimers(requestId: string): void {
        const key = dialogKey(requestId);
        for (const cancel of this.timers.get(key) ?? []) cancel();
        this.timers.delete(key);
    }

    private clearTimers(requestId: string): void {
        this.clearDialogTimers(requestId);
        for (const cancel of this.timers.get(requestId) ?? []) cancel();
        this.timers.delete(requestId);
    }

    private persist(): void {
        const snapshot: Record<string, MinimalRecord> = {};
        for (const req of this.requests.values()) snapshot[req.requestId] = toMinimalRecord(req);
        this.persistChain = this.persistChain
            .then(() => this.env.storage.set({ [PASSKEY_REQUESTS_KEY]: snapshot }))
            .catch(() => this.env.log("warn", "passkey request state could not be saved"));
    }

    // Like persist(), but resolves once the write has happened.
    private persistNow(): Promise<void> {
        this.persist();
        return this.persistChain;
    }

    private findByCall(connId: number, callId: number): PasskeyRequest | undefined {
        return Array.from(this.requests.values()).find(r => r.bridgeConnId === connId && r.callId === callId);
    }

    private activeForTab(tabId: number): boolean {
        return Array.from(this.requests.values()).some(r => r.tabId === tabId);
    }

    private countPreparing(): number {
        return Array.from(this.requests.values()).filter(r => r.state === PasskeyState.Preparing).length;
    }

    // A consent page (window or popup) is open for some request: no second request may start (9.2).
    private consentSurfaceOpen(): boolean {
        return Array.from(this.requests.values()).some(r => r.surface !== null);
    }
}

function candidateInfo(p: TaggedPasskey, index: number): CandidateInfo {
    return {
        index,
        username: p.info.username,
        title: p.info.title,
        dbName: p.info.dbName,
        groupPath: p.info.groupPath,
        createdAt: p.info.createdAt ?? ""
    };
}

function encodeBase64url(text: string): string {
    return base64urlEncode(new TextEncoder().encode(text));
}
