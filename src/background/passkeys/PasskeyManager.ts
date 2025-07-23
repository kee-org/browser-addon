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
import { advance, isTerminal, PasskeyState, toMinimalRecord, type CandidateInfo, type MinimalRecord, type PasskeyRequest } from "./PasskeyRequest";
import { approvalGateFailure } from "./approvalGates";
import { isConsentWindowSender } from "./dialogPort";
import { originOfSender, hintsAgree, tabIsForegroundAndFocused, type SenderFacts, type SenderLike } from "./senderContext";
import { createPasskeyRpc, findPasskeysRpc, getPasskeyAssertionRpc, sameCredentialId, type RpcSend, type SessionLike, type TaggedDatabase, type TaggedPasskey } from "./passkeyRpc";
import { verifyAssertResult, verifyCreateResult, type Digest } from "./serverResultVerification";
import { dialogContextFor } from "./dialogContext";
import { closeConsentWindow, openConsentWindow, refocusOriginatingTab, type TabsApi, type WindowsApi } from "./consentWindow";
import { RequestLimiter } from "./limits";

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

// Everything the manager needs from the outside world.
export interface PasskeyEnv {
    runtimeId: string;
    dialogUrl: string;
    now(): number;
    random(length: number): Uint8Array;
    digest: Digest;
    schedule(ms: number, run: () => void): () => void;
    psl: PublicSuffixLookup;
    windows: WindowsApi;
    tabs: TabsApi;
    storage: SessionStorageApi;
    sessions(): SessionLike[];
    rpcSend: RpcSend;
    appReady(): boolean;
    settings(): { enabled: boolean; mruGroup: Record<string, string>; siteDisabled(origin: string): boolean };
    notifyPossibleSave(rpId: string): void;
    log(level: "debug" | "warn", message: string): void;
}

interface Conn {
    id: number;
    port: PortLike;
}

interface Held {
    passkeys: TaggedPasskey[];
    databases: TaggedDatabase[];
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

function getOptionsSupported(o: PlainGetOptions): boolean {
    return !o.unsupportedExtensions && o.mediation !== "conditional" && o.mediation !== "silent" && o.userVerification !== "required";
}

function isCreateOp(op: Op): boolean {
    return op === Op.Create;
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

    constructor(private env: PasskeyEnv) {}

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
            if (req.state === PasskeyState.AwaitingUser || req.state === PasskeyState.Failed) {
                this.env.log("debug", `passkey consent window closed for ${req.rpId}`);
                this.limiter.noteDecline(req.origin, this.env.now());
            }
            this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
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
        if (this.activeForTab(facts.tabId)) return this.claimAndReject(conn, msg.callId);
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

    // Synchronous checks (9.2). Returns the request record when Kee may handle the call.
    private precheck(conn: Conn, msg: BeginMessage, facts: SenderFacts, now: number): PasskeyRequest | null {
        const settings = this.env.settings();
        if (!settings.enabled || settings.siteDisabled(facts.origin)) return null;
        if (!hintsAgree(facts.origin, msg.hints) || !tabIsForegroundAndFocused(conn.port.sender, msg.hints)) return null;
        if (this.consentWindowOpen() || this.countPreparing() >= MAX_PREPARING || !this.env.appReady()) return null;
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
            expiresAt: now + LIFETIME_MS,
            dialogTokenHash: null,
            dialogWindowId: null,
            dialogPort: null,
            armedAt: null,
            rendered: false,
            lastAlive: now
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
        const found = await this.withDeadline(
            findPasskeysRpc(this.env.rpcSend, sessions, {
                rpId: req.rpId,
                origin: req.origin,
                credentialIds: ids.length > 0 ? ids : null,
                dbFileName: null
            }),
            ms
        );
        if (found === NO_REPLY || !found.ok) return false;
        const passkeys = found.value.passkeys.filter(p => p.info.rpId === req.rpId);
        if (req.op === Op.Create) {
            req.excludedHit = passkeys.some(p => req.excludeIds.some(x => sameCredentialId(x, p.info.credentialId)));
            const databases = found.value.databases.filter(d => d.info.canCreate);
            if (databases.length === 0 && !req.excludedHit) return false;
            req.databases = databases.map((d, index) => ({ index, name: d.info.dbName }));
            this.held.set(req.requestId, { passkeys: [], databases });
            return true;
        }
        const matches = passkeys.filter(p => req.allowIds.length === 0 || req.allowIds.some(x => sameCredentialId(x, p.info.credentialId)));
        if (matches.length === 0) return false;
        req.candidates = matches.map((p, index) => candidateInfo(p, index));
        this.held.set(req.requestId, { passkeys: matches, databases: [] });
        return true;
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
        if (!advance(req, PasskeyState.Preparing, PasskeyState.AwaitingUser)) return;
        req.dialogTokenHash = hash;
        let windowId: number;
        try {
            windowId = await openConsentWindow(this.env.windows, `${this.env.dialogUrl}#t=${token}`);
        } catch {
            return void this.refocusThenFallThrough(req);
        }
        if (req.state !== PasskeyState.AwaitingUser) {
            await closeConsentWindow(this.env.windows, windowId);
            return;
        }
        req.dialogWindowId = windowId;
        this.persist();
        this.startDialogTimers(req);
    }

    private startDialogTimers(req: PasskeyRequest): void {
        this.addTimer(req.requestId, RENDER_DEADLINE_MS, () => {
            if (req.state === PasskeyState.AwaitingUser && !req.rendered) void this.refocusThenFallThrough(req);
        });
        this.addTimer(req.requestId, req.userTimeoutMs, () => this.userGaveUp(req));
        this.addTimer(req.requestId, Math.max(0, req.expiresAt - this.env.now()), () =>
            this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed)
        );
        this.watchDialog(req);
    }

    private watchDialog(req: PasskeyRequest): void {
        this.addTimer(req.requestId, DIALOG_CHECK_MS, () => {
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
        this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
    }

    private requestForDialogPort(port: PortLike): PasskeyRequest | undefined {
        return Array.from(this.requests.values()).find(r => r.dialogPort === port);
    }

    private expectation(req: PasskeyRequest) {
        return { runtimeId: this.env.runtimeId, windowId: req.dialogWindowId, pageUrl: this.env.dialogUrl };
    }

    // The consent window closed or its port dropped: this counts as Cancel (F-01, SI-8).
    private onDialogDisconnect(port: PortLike): void {
        const req = this.requestForDialogPort(port);
        if (!req) return;
        if (req.state === PasskeyState.AwaitingUser || req.state === PasskeyState.Failed) {
            this.limiter.noteDecline(req.origin, this.env.now());
        }
        this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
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
        const req = Array.from(this.requests.values()).find(
            r => r.state === PasskeyState.AwaitingUser && r.dialogTokenHash === hash && r.dialogPort === null
        );
        if (!req || !isConsentWindowSender(port.sender, this.expectation(req))) return;
        req.dialogPort = port;
        req.lastAlive = this.env.now();
        this.sendDialog(port, dialogContextFor(req));
    }

    private sendDialog(port: PortLike, message: BackgroundToDialog): void {
        const valid = parseBackgroundToDialog(message);
        if (valid) this.rawPost(port, valid);
    }

    private onDecide(req: PasskeyRequest, port: PortLike, msg: DecideMessage): void {
        if (!isConsentWindowSender(port.sender, this.expectation(req))) return;
        if (msg.action === DialogAction.Cancel) {
            if (req.state === PasskeyState.AwaitingUser) this.limiter.noteDecline(req.origin, this.env.now());
            this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed);
            return;
        }
        if (msg.action === DialogAction.UseBrowser) {
            if (req.state === PasskeyState.AwaitingUser || req.state === PasskeyState.Failed) void this.refocusThenFallThrough(req);
            return;
        }
        this.onApprove(req, port, msg);
    }

    private onApprove(req: PasskeyRequest, port: PortLike, msg: DecideMessage): void {
        const failure = approvalGateFailure({
            state: req.state,
            boundPortIsSender: req.dialogPort === port,
            senderIsConsentWindow: isConsentWindowSender(port.sender, this.expectation(req)),
            trusted: msg.trusted,
            focused: msg.focused,
            armedAt: req.armedAt,
            now: this.env.now(),
            bridgeConnected: this.conns.has(req.bridgeConnId)
        });
        if (failure !== null) return;
        if (req.excludedHit) return void this.terminate(req, PasskeyState.Aborted, RejectCode.InvalidState);
        const index = this.selectionIndex(req, msg.selection);
        if (index === null) return;
        if (!advance(req, PasskeyState.AwaitingUser, PasskeyState.Approved)) return;
        advance(req, PasskeyState.Approved, PasskeyState.Signing);
        this.persist();
        this.sendDialogState(req, DialogPhase.Signing);
        void (req.op === Op.Create ? this.doCreate(req, index) : this.doGet(req, index));
    }

    // Only indices into the lists the background supplied are accepted (SI-3). A group choice from the
    // dialog is ignored in v1 (coordinator decision 1); "existing entry" is not offered in this version.
    private selectionIndex(req: PasskeyRequest, selection: DecideMessage["selection"]): number | null {
        if (req.op === Op.Create) {
            if (selection?.mode === SelectionMode.Existing) return null;
            const index = selection?.dbIndex ?? (req.databases.length === 1 ? 0 : undefined);
            return isIndexIn(index, req.databases.length) ? index : null;
        }
        const index = selection?.candidateIndex ?? (req.candidates.length === 1 ? 0 : undefined);
        return isIndexIn(index, req.candidates.length) ? index : null;
    }

    // ---- signing -----------------------------------------------------------------------------

    private async doCreate(req: PasskeyRequest, index: number): Promise<void> {
        const held = this.held.get(req.requestId);
        const target = held?.databases[index];
        if (!target || !req.createUser) return this.failAfterApproval(req, PasskeyErrorCode.Internal);
        const parent = this.env.settings().mruGroup[target.info.dbFileName];
        const payload: CreatePasskeyRequest = {
            requestId: req.requestId,
            dbFileName: target.info.dbFileName,
            parentGroupUuid: typeof parent === "string" ? parent : null,
            existingEntryUuid: null,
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
        const credentialId = reply.value.credentialId;
        this.complete(req, {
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
            credProps: req.createUser.credProps ? { rk: true } : null
        });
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
        const verified = expected ? await verifyAssertResult(reply.value, req.rpId, expected, this.env.digest) : null;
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
        this.addTimer(req.requestId, ERROR_AUTO_REJECT_MS, () => this.terminate(req, PasskeyState.Aborted, RejectCode.NotAllowed));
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

    // ---- bookkeeping -------------------------------------------------------------------------

    // Moves the request to a terminal state and releases everything it holds. Returns false when it was
    // already terminal, so every outcome happens at most once.
    private terminate(req: PasskeyRequest, to: PasskeyState.Aborted | PasskeyState.FellThrough, outcome: Outcome | null): boolean {
        if (isTerminal(req.state)) return false;
        const from = req.state;
        if (!advance(req, from, to)) return false;
        if (from === PasskeyState.Signing && req.op === Op.Create) this.env.notifyPossibleSave(req.rpId);
        this.retire(req);
        if (outcome !== null) this.sendDecision(req.bridgeConnId, req.callId, outcome);
        return true;
    }

    private retire(req: PasskeyRequest): void {
        this.clearTimers(req.requestId);
        this.waiters.delete(keyOf(req.bridgeConnId, req.callId));
        this.requests.delete(req.requestId);
        this.held.delete(req.requestId);
        const windowId = req.dialogWindowId;
        req.dialogWindowId = null;
        req.dialogPort = null;
        void closeConsentWindow(this.env.windows, windowId);
        this.persist();
    }

    private addTimer(requestId: string, ms: number, run: () => void): void {
        const cancel = this.env.schedule(ms, run);
        const list = this.timers.get(requestId) ?? [];
        list.push(cancel);
        this.timers.set(requestId, list);
    }

    private clearTimers(requestId: string): void {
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

    private findByCall(connId: number, callId: number): PasskeyRequest | undefined {
        return Array.from(this.requests.values()).find(r => r.bridgeConnId === connId && r.callId === callId);
    }

    private activeForTab(tabId: number): boolean {
        return Array.from(this.requests.values()).some(r => r.tabId === tabId);
    }

    private countPreparing(): number {
        return Array.from(this.requests.values()).filter(r => r.state === PasskeyState.Preparing).length;
    }

    private consentWindowOpen(): boolean {
        return Array.from(this.requests.values()).some(r => r.dialogWindowId !== null);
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
