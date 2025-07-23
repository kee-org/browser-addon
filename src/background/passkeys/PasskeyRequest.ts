// The per-call request record and its forward-only state machine (PASSKEYS_PLAN 9.1, SI-3, SI-24).
// Pure: no storage, no timers. The only data written to chrome.storage.session is the minimal record
// below (SI-23, F-12). Everything else stays in memory.

import type { Op, Uv } from "../../passkeys/messages";

export const enum PasskeyState {
    Preparing = "preparing",
    AwaitingUser = "awaitingUser",
    Approved = "approved",
    Signing = "signing",
    Completed = "completed",
    Failed = "failed",
    Aborted = "aborted",
    FellThrough = "fellThrough"
}

// Transitions that may happen. Anything else is refused by advance().
const NEXT: Record<PasskeyState, readonly PasskeyState[]> = {
    [PasskeyState.Preparing]: [PasskeyState.AwaitingUser, PasskeyState.Aborted, PasskeyState.FellThrough],
    [PasskeyState.AwaitingUser]: [PasskeyState.Approved, PasskeyState.Aborted, PasskeyState.FellThrough],
    [PasskeyState.Approved]: [PasskeyState.Signing, PasskeyState.Aborted],
    [PasskeyState.Signing]: [PasskeyState.Completed, PasskeyState.Failed, PasskeyState.Aborted],
    [PasskeyState.Failed]: [PasskeyState.Aborted, PasskeyState.FellThrough],
    [PasskeyState.Completed]: [],
    [PasskeyState.Aborted]: [],
    [PasskeyState.FellThrough]: []
};

const TERMINAL = new Set<PasskeyState>([PasskeyState.Completed, PasskeyState.Aborted, PasskeyState.FellThrough]);

export function isTerminal(state: PasskeyState): boolean {
    return TERMINAL.has(state);
}

// Moves the request from `from` to `to` only if it is currently in `from` and the move is allowed.
// Returns false (and changes nothing) otherwise, so a repeated approval or a late result is a no-op.
export function advance(req: { state: PasskeyState }, from: PasskeyState, to: PasskeyState): boolean {
    if (req.state !== from || !NEXT[from].includes(to)) return false;
    req.state = to;
    return true;
}

export interface CandidateInfo {
    index: number;
    username: string;
    title: string;
    dbName: string;
    groupPath: string;
    createdAt: string;
}

export interface DatabaseInfo {
    index: number;
    name: string;
}

// The in-memory request. Never persisted as a whole (SI-23). Session managers are kept in a
// separate map (SI-26), never on this object.
export interface PasskeyRequest {
    requestId: string;
    op: Op;
    tabId: number;
    bridgeConnId: number;
    callId: number;
    origin: string;
    rpId: string;
    challengeB64u: string;
    clientDataJSON: string;
    uv: Uv;
    userTimeoutMs: number;
    createUser: { userId: string; userName: string; userDisplayName: string; rpName: string; credProps: boolean } | null;
    excludeIds: string[];
    allowIds: string[];
    excludedHit: boolean;
    databases: DatabaseInfo[];
    candidates: CandidateInfo[];
    state: PasskeyState;
    createdAt: number;
    expiresAt: number;
    dialogTokenHash: string | null;
    dialogWindowId: number | null;
    dialogPort: unknown;
    armedAt: number | null;
    // The consent window reported `rendered` (its context was shown).
    rendered: boolean;
    // Last message from the consent window. Silence for 40 s aborts the request (9.3).
    lastAlive: number;
}

// The only fields that may be written to chrome.storage.session (SI-23, F-12, 9.4).
export interface MinimalRecord {
    requestId: string;
    op: Op;
    rpId: string;
    state: PasskeyState;
    tabId: number;
    dialogWindowId: number | null;
    createdAt: number;
    expiresAt: number;
}

export const MINIMAL_RECORD_KEYS: readonly string[] = [
    "requestId",
    "op",
    "rpId",
    "state",
    "tabId",
    "dialogWindowId",
    "createdAt",
    "expiresAt"
];

export function toMinimalRecord(req: PasskeyRequest): MinimalRecord {
    return {
        requestId: req.requestId,
        op: req.op,
        rpId: req.rpId,
        state: req.state,
        tabId: req.tabId,
        dialogWindowId: req.dialogWindowId,
        createdAt: req.createdAt,
        expiresAt: req.expiresAt
    };
}
