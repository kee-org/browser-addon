// Message formats for every channel of the passkey feature (plan sections 6.2 to 6.7), with a
// validator per direction. Pure: no browser APIs.
//
// Each message kind is declared once as a spec (exact field names and checks). A parser reads the
// tag, looks the kind up with an own-property check, and accepts only messages whose keys are exactly
// that kind's keys. Results are fresh plain objects, and an oversize message is refused. Parsers never
// throw and never return the input object.
//
// Channels: MAIN<->isolated use `k` and `tok`; isolated<->background and dialog<->background use `kind`.
// Decisions and results use `d` as well (for example k "decision" with d "created").

import {
    CALL_ID_MAX,
    CREDENTIAL_ID_MAX_BYTES,
    CREDENTIAL_ID_MIN_BYTES,
    DISPLAY_STRING_MAX_CHARS,
    GROUP_LIST_MAX,
    INDEX_MAX,
    LIST_MAX_ENTRIES,
    MESSAGE_MAX_CHARS,
    ORIGIN_MAX_LENGTH,
    RESULT_BLOB_MAX_BYTES,
    RP_ID_MAX_LENGTH,
    SIGNAL_IDS_MAX,
    SIGNAL_TEXT_MAX_BYTES
} from "./constants";
import { base64urlOf, boolOf, intOf, listOf, parseCreateOptions, parseGetOptions, parseHints, readPlainArray, readPlainObject, strOf } from "./optionsSchema";
import type { PlainCreateOptions, PlainGetOptions, PlainHints } from "./optionsSchema";
import { isRejectCode, RejectCode } from "./errors";

export const enum MainKind {
    Ping = "ping",
    Pong = "pong",
    Begin = "begin",
    Abort = "abort",
    Decision = "decision",
    Signal = "signal"
}

export const enum BridgeKind {
    Begin = "begin",
    Abort = "abort",
    Claimed = "claimed",
    Refused = "refused",
    FocusState = "focusState",
    Ready = "ready",
    Claim = "claim",
    QueryFocus = "queryFocus",
    Decision = "decision",
    Result = "result",
    Signal = "signal"
}

export const enum DialogKind {
    Hello = "hello",
    Alive = "alive",
    Rendered = "rendered",
    Armed = "armed",
    Disarmed = "disarmed",
    Decide = "decide",
    Context = "context",
    State = "state"
}

export const enum Op {
    Create = "create",
    Get = "get"
}

export const enum Decided {
    Pending = "pending",
    Fallthrough = "fallthrough",
    Reject = "reject",
    Created = "created",
    Asserted = "asserted"
}

export const enum DialogAction {
    Approve = "approve",
    Cancel = "cancel",
    UseBrowser = "useBrowser",
    // Conditional requests only (F3): hand the request back to the field and show the normal password matches.
    ShowPasswords = "showPasswords"
}

export const enum SelectionMode {
    New = "new",
    Existing = "existing"
}

export const enum DialogPhase {
    Signing = "signing",
    Done = "done",
    Error = "error",
    // The request has ended (any terminal state). The consent page closes itself (popup or window).
    Closed = "closed"
}

export const enum Uv {
    Required = "required",
    Preferred = "preferred",
    Discouraged = "discouraged"
}

// ---- field checks: each returns the checked value, or undefined when invalid ---------------------

type Check = (value: unknown) => unknown;
interface Optional {
    optional: Check;
}
type Spec = Record<string, Check | Optional>;
interface Entry {
    spec: Spec;
    post?: (record: Record<string, unknown>) => Record<string, unknown> | null;
}
type Table = Record<string, Entry>;

const lit = (expected: string | number): Check => value => (value === expected ? expected : undefined);
const oneOf = (values: readonly string[]): Check => value =>
    typeof value === "string" && values.includes(value) ? value : undefined;
const opt = (check: Check): Optional => ({ optional: check });
const anyValue: Check = value => value;
const boolCheck: Check = value => boolOf(value);
const intCheck = (min: number, max: number): Check => value => intOf(value, min, max);
const strCheck = (max: number): Check => value => strOf(value, max);
const callIdCheck = intCheck(0, CALL_ID_MAX);
const indexCheck = intCheck(0, INDEX_MAX);
// -1 means "no default": the list the default refers to is empty.
const defaultIndexCheck = intCheck(-1, INDEX_MAX);
const tokenCheck: Check = value => base64urlOf(value, 16, 16);
const credentialIdCheck: Check = value => base64urlOf(value, CREDENTIAL_ID_MIN_BYTES, CREDENTIAL_ID_MAX_BYTES);
const blobCheck: Check = value => base64urlOf(value, 1, RESULT_BLOB_MAX_BYTES);
const signatureCheck: Check = value => base64urlOf(value, 8, 72);
const spkiCheck: Check = value => base64urlOf(value, 91, 91);
const userHandleCheck: Check = value => (value === null ? null : base64urlOf(value, 1, 64));
const userIdCheck: Check = value => base64urlOf(value, 1, 64);
const rpIdCheck: Check = value => strOf(value, RP_ID_MAX_LENGTH);
const acceptedIdsCheck: Check = value => listOf(value, SIGNAL_IDS_MAX, credentialIdCheck);
// Text of 1 to SIGNAL_TEXT_MAX_BYTES UTF-8 bytes (a UTF-16 unit is at least one byte, so the length is checked first).
const signalTextCheck = (min: number): Check => value => {
    if (typeof value !== "string" || value.length > SIGNAL_TEXT_MAX_BYTES) return undefined;
    const bytes = new TextEncoder().encode(value).length;
    return bytes >= min && bytes <= SIGNAL_TEXT_MAX_BYTES ? value : undefined;
};
const rejectCheck: Check = value => (isRejectCode(value) ? value : undefined);
const errorCodeCheck: Check = value => (typeof value === "string" && /^[A-Z_]{1,64}$/.test(value) ? value : undefined);
const transportsCheck: Check = value => {
    const list = readPlainArray(value, 4);
    return list && list.length === 1 && list[0] === "internal" ? ["internal"] : undefined;
};
const credPropsCheck: Check = value => {
    if (value === null) return null;
    const o = readPlainObject(value, ["rk"]);
    return o && o.rk === true ? { rk: true } : undefined;
};
const hintsCheck: Check = value => parseHints(value) ?? undefined;
const recordCheck = (spec: Spec): Check => value => recordOf(value, spec) ?? undefined;
const listCheck = (max: number, spec: Spec): Check => value =>
    listOf(value, max, item => recordOf(item, spec) ?? undefined);

// Keeps only the fields the spec names. Required fields must be present; optional fields may be absent
// or undefined. Unknown keys are refused by readPlainObject.
function recordOf(value: unknown, spec: Spec): Record<string, unknown> | null {
    const keys = Object.keys(spec);
    const o = readPlainObject(value, keys);
    if (!o) return null;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
        const rule = spec[key];
        const present = Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined;
        if (!present) {
            if (typeof rule === "function") return null;
            continue;
        }
        const checked = (typeof rule === "function" ? rule : rule.optional)(o[key]);
        if (checked === undefined) return null;
        out[key] = checked;
    }
    return out;
}

// ---- shared specs and post-checks ----------------------------------------------------------------

const MAIN_ENVELOPE: Spec = { v: lit(1), tok: tokenCheck };

const CREATED_FIELDS: Spec = {
    id: credentialIdCheck,
    rawId: credentialIdCheck,
    clientDataJSON: blobCheck,
    attestationObject: blobCheck,
    transports: transportsCheck,
    publicKey: spkiCheck,
    publicKeyAlgorithm: lit(-7),
    authenticatorData: blobCheck,
    credProps: credPropsCheck
};

const ASSERTED_FIELDS: Spec = {
    id: credentialIdCheck,
    rawId: credentialIdCheck,
    clientDataJSON: blobCheck,
    authenticatorData: blobCheck,
    signature: signatureCheck,
    userHandle: userHandleCheck
};

// The credential id and its raw form are the same bytes. Compared on decoded bytes, not spelling (SI-19b):
// the strings are canonical base64url because they passed base64urlOf, so string equality is byte equality.
const sameIdPost = (record: Record<string, unknown>) => (record.id === record.rawId ? record : null);

// Attaches the options parsed for the begin message's op. Options of the other op are refused.
const withOptionsPost = (record: Record<string, unknown>) => {
    const opts = record.op === Op.Create ? parseCreateOptions(record.opts) : parseGetOptions(record.opts);
    return opts ? { ...record, opts } : null;
};

const OPTIONS_CHECK = anyValue;

const SELECTION_SPEC: Spec = {
    candidateIndex: opt(indexCheck),
    dbIndex: opt(indexCheck),
    groupIndex: opt(indexCheck),
    mode: opt(oneOf([SelectionMode.New, SelectionMode.Existing])),
    existingIndex: opt(indexCheck)
};

const CANDIDATE_SPEC: Spec = {
    index: indexCheck,
    username: strCheck(512),
    title: strCheck(512),
    dbName: strCheck(512),
    groupPath: strCheck(512),
    createdAt: strCheck(40)
};

// The dialog never sees group uuids: a group is chosen by its index in the flat `groups` list.
const DATABASE_SPEC: Spec = { index: indexCheck, name: strCheck(512), defaultGroupIndex: defaultIndexCheck };
const GROUP_SPEC: Spec = { index: indexCheck, dbIndex: indexCheck, path: strCheck(512) };
const EXISTING_SPEC: Spec = { index: indexCheck, title: strCheck(512), username: strCheck(512), dbIndex: indexCheck };

const CONTEXT_SPEC: Spec = {
    kind: lit(DialogKind.Context),
    op: oneOf([Op.Create, Op.Get]),
    origin: strCheck(ORIGIN_MAX_LENGTH),
    rpId: strCheck(RP_ID_MAX_LENGTH),
    idn: boolCheck,
    rpNameDisplay: strCheck(DISPLAY_STRING_MAX_CHARS),
    userNameDisplay: strCheck(DISPLAY_STRING_MAX_CHARS),
    userDisplayNameDisplay: strCheck(DISPLAY_STRING_MAX_CHARS),
    timeoutMs: intCheck(0, 300000),
    uv: oneOf([Uv.Required, Uv.Preferred, Uv.Discouraged]),
    excluded: boolCheck,
    // Conditional get only (F3): the request came from a conditional call, and the clicked frame has password matches.
    conditional: opt(boolCheck),
    passwordsAvailable: opt(boolCheck),
    candidates: opt(listCheck(LIST_MAX_ENTRIES, CANDIDATE_SPEC)),
    databases: opt(listCheck(LIST_MAX_ENTRIES, DATABASE_SPEC)),
    groups: opt(listCheck(GROUP_LIST_MAX, GROUP_SPEC)),
    existingEntries: opt(listCheck(LIST_MAX_ENTRIES, EXISTING_SPEC)),
    defaultExistingIndex: opt(defaultIndexCheck)
};

// A get context lists candidates only. A create context lists databases, groups and existing entries
// (with the default existing index) and no candidates.
const CREATE_ONLY_KEYS = ["databases", "groups", "existingEntries", "defaultExistingIndex"];
function contextShapePost(record: Record<string, unknown>) {
    const has = (key: string) => Object.prototype.hasOwnProperty.call(record, key);
    if (record.op === Op.Create) return CREATE_ONLY_KEYS.every(has) && !has("candidates") ? record : null;
    return has("candidates") && !CREATE_ONLY_KEYS.some(has) ? record : null;
}

const ENV_OUT: Spec = { v: lit(1), tok: tokenCheck, k: lit(MainKind.Decision) };

// ---- tables: one per direction ------------------------------------------------------------------

// Signals (F6): one spec per kind of SignalPasskeys. The members follow the server contract exactly; a member
// that does not apply to the kind is refused by the strict key check.
const SIGNAL_KINDS: Record<string, Spec> = {
    unknownCredential: { rpId: rpIdCheck, credentialId: credentialIdCheck },
    allAcceptedCredentials: { rpId: rpIdCheck, userId: userIdCheck, acceptedCredentialIds: acceptedIdsCheck },
    currentUserDetails: { rpId: rpIdCheck, userId: userIdCheck, name: signalTextCheck(1), displayName: opt(signalTextCheck(0)) }
};

// The table entries for one envelope (the MAIN side's k, or the bridge's kind).
function signalEntries(envelope: Spec): Table {
    const entries: Table = {};
    for (const s of Object.keys(SIGNAL_KINDS)) entries[`signal:${s}`] = { spec: { ...envelope, s: lit(s), ...SIGNAL_KINDS[s] } };
    return entries;
}

const MAIN_TO_ISOLATED: Table = {
    ...signalEntries({ ...MAIN_ENVELOPE, k: lit(MainKind.Signal) }),
    ping: { spec: { ...MAIN_ENVELOPE, k: lit(MainKind.Ping), n: callIdCheck } },
    begin: {
        spec: { ...MAIN_ENVELOPE, k: lit(MainKind.Begin), callId: callIdCheck, op: oneOf([Op.Create, Op.Get]), opts: OPTIONS_CHECK },
        post: withOptionsPost
    },
    abort: { spec: { ...MAIN_ENVELOPE, k: lit(MainKind.Abort), callId: callIdCheck } }
};

const ISOLATED_TO_MAIN: Table = {
    pong: { spec: { ...MAIN_ENVELOPE, k: lit(MainKind.Pong), n: callIdCheck } },
    "decision:pending": { spec: { ...ENV_OUT, callId: callIdCheck, d: lit(Decided.Pending) } },
    "decision:fallthrough": { spec: { ...ENV_OUT, callId: callIdCheck, d: lit(Decided.Fallthrough) } },
    "decision:reject": { spec: { ...ENV_OUT, callId: callIdCheck, d: lit(Decided.Reject), code: rejectCheck } },
    "decision:created": { spec: { ...ENV_OUT, callId: callIdCheck, d: lit(Decided.Created), ...CREATED_FIELDS }, post: sameIdPost },
    "decision:asserted": { spec: { ...ENV_OUT, callId: callIdCheck, d: lit(Decided.Asserted), ...ASSERTED_FIELDS }, post: sameIdPost }
};

const ISOLATED_TO_BACKGROUND: Table = {
    begin: {
        spec: {
            kind: lit(BridgeKind.Begin),
            callId: callIdCheck,
            op: oneOf([Op.Create, Op.Get]),
            opts: OPTIONS_CHECK,
            hints: hintsCheck
        },
        post: withOptionsPost
    },
    ...signalEntries({ kind: lit(BridgeKind.Signal) }),
    abort: { spec: { kind: lit(BridgeKind.Abort), callId: callIdCheck } },
    claimed: { spec: { kind: lit(BridgeKind.Claimed), callId: callIdCheck } },
    refused: { spec: { kind: lit(BridgeKind.Refused), callId: callIdCheck } },
    focusState: { spec: { kind: lit(BridgeKind.FocusState), callId: callIdCheck, focused: boolCheck, visible: boolCheck } }
};

const BACKGROUND_TO_ISOLATED: Table = {
    ready: { spec: { kind: lit(BridgeKind.Ready) } },
    claim: { spec: { kind: lit(BridgeKind.Claim), callId: callIdCheck } },
    queryFocus: { spec: { kind: lit(BridgeKind.QueryFocus), callId: callIdCheck } },
    "decision:pending": { spec: { kind: lit(BridgeKind.Decision), callId: callIdCheck, d: lit(Decided.Pending) } },
    "decision:fallthrough": { spec: { kind: lit(BridgeKind.Decision), callId: callIdCheck, d: lit(Decided.Fallthrough) } },
    "decision:reject": { spec: { kind: lit(BridgeKind.Decision), callId: callIdCheck, d: lit(Decided.Reject), code: rejectCheck } },
    "result:created": { spec: { kind: lit(BridgeKind.Result), callId: callIdCheck, d: lit(Decided.Created), ...CREATED_FIELDS }, post: sameIdPost },
    "result:asserted": { spec: { kind: lit(BridgeKind.Result), callId: callIdCheck, d: lit(Decided.Asserted), ...ASSERTED_FIELDS }, post: sameIdPost }
};

const DIALOG_TO_BACKGROUND: Table = {
    hello: { spec: { kind: lit(DialogKind.Hello), token: tokenCheck } },
    alive: { spec: { kind: lit(DialogKind.Alive) } },
    rendered: { spec: { kind: lit(DialogKind.Rendered) } },
    armed: { spec: { kind: lit(DialogKind.Armed) } },
    disarmed: { spec: { kind: lit(DialogKind.Disarmed) } },
    decide: {
        spec: {
            kind: lit(DialogKind.Decide),
            action: oneOf([DialogAction.Approve, DialogAction.Cancel, DialogAction.UseBrowser, DialogAction.ShowPasswords]),
            trusted: boolCheck,
            focused: boolCheck,
            selection: opt(recordCheck(SELECTION_SPEC))
        }
    }
};

const BACKGROUND_TO_DIALOG: Table = {
    context: { spec: CONTEXT_SPEC, post: contextShapePost },
    state: {
        spec: {
            kind: lit(DialogKind.State),
            phase: oneOf([DialogPhase.Signing, DialogPhase.Done, DialogPhase.Error, DialogPhase.Closed]),
            errorCode: opt(errorCodeCheck)
        }
    }
};

// ---- parsing ------------------------------------------------------------------------------------

function keysOf(table: Table): string[] {
    const keys = new Set<string>();
    for (const tag of Object.keys(table)) {
        for (const key of Object.keys(table[tag].spec)) keys.add(key);
    }
    return Array.from(keys);
}

// The tag of a message: its kind field, with the variant appended (d for decision and result, s for signal).
function tagOf(head: Record<string, unknown>, field: string): string | null {
    const base = head[field];
    if (typeof base !== "string") return null;
    if (base === "signal") return typeof head.s === "string" ? `${base}:${head.s}` : null;
    if (base !== "decision" && base !== "result") return base;
    return typeof head.d === "string" ? `${base}:${head.d}` : null;
}

function withinBudget(record: Record<string, unknown>): boolean {
    try {
        return JSON.stringify(record).length <= MESSAGE_MAX_CHARS;
    } catch {
        return false;
    }
}

// Returns the validated record (typed by the caller), or null. The caller supplies the type.
function parseTagged(value: unknown, field: string, table: Table): unknown {
    const head = readPlainObject(value, keysOf(table));
    if (!head) return null;
    const tag = tagOf(head, field);
    if (tag === null || !Object.prototype.hasOwnProperty.call(table, tag)) return null;
    const entry = table[tag];
    const record = recordOf(head, entry.spec);
    if (!record) return null;
    const finished = entry.post ? entry.post(record) : record;
    return finished && withinBudget(finished) ? finished : null;
}

// ---- public types -------------------------------------------------------------------------------

export interface Envelope {
    v: 1;
    tok: string;
}

export interface MainPing extends Envelope {
    k: MainKind.Ping;
    n: number;
}

export interface MainBegin extends Envelope {
    k: MainKind.Begin;
    callId: number;
    op: Op;
    opts: PlainCreateOptions | PlainGetOptions;
}

export interface MainAbort extends Envelope {
    k: MainKind.Abort;
    callId: number;
}

// A passkey signal (F6), as the MAIN script posts it to the bridge. The bridge relays it to the background.
export type SignalMessage =
    | { s: "unknownCredential"; rpId: string; credentialId: string }
    | { s: "allAcceptedCredentials"; rpId: string; userId: string; acceptedCredentialIds: string[] }
    | { s: "currentUserDetails"; rpId: string; userId: string; name: string; displayName?: string };

export type MainSignal = Envelope & { k: MainKind.Signal } & SignalMessage;

export type MainToIsolated = MainPing | MainBegin | MainAbort | MainSignal;

export interface CreatedFields {
    id: string;
    rawId: string;
    clientDataJSON: string;
    attestationObject: string;
    transports: string[];
    publicKey: string;
    publicKeyAlgorithm: -7;
    authenticatorData: string;
    credProps: { rk: true } | null;
}

export interface AssertedFields {
    id: string;
    rawId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
}

export type IsolatedToMain =
    | (Envelope & { k: MainKind.Pong; n: number })
    | (Envelope & { k: MainKind.Decision; callId: number; d: Decided.Pending | Decided.Fallthrough })
    | (Envelope & { k: MainKind.Decision; callId: number; d: Decided.Reject; code: RejectCode })
    | (Envelope & { k: MainKind.Decision; callId: number; d: Decided.Created } & CreatedFields)
    | (Envelope & { k: MainKind.Decision; callId: number; d: Decided.Asserted } & AssertedFields);

export interface BridgeHints {
    docOrigin: string;
    secure: boolean;
    activation: boolean | null;
    focused: boolean;
    visible: boolean;
    isTop: boolean;
    prerendering: boolean;
}

export type IsolatedToBackground =
    | ({ kind: BridgeKind.Signal } & SignalMessage)
    | { kind: BridgeKind.Begin; callId: number; op: Op; opts: PlainCreateOptions | PlainGetOptions; hints: PlainHints }
    | { kind: BridgeKind.Abort | BridgeKind.Claimed | BridgeKind.Refused; callId: number }
    | { kind: BridgeKind.FocusState; callId: number; focused: boolean; visible: boolean };

export type BackgroundToIsolated =
    | { kind: BridgeKind.Ready }
    | { kind: BridgeKind.Claim | BridgeKind.QueryFocus; callId: number }
    // pending: Kee is listening for a conditional call (F3). Only sent for conditional calls.
    | { kind: BridgeKind.Decision; callId: number; d: Decided.Pending }
    | { kind: BridgeKind.Decision; callId: number; d: Decided.Fallthrough | Decided.Reject; code?: RejectCode }
    | ({ kind: BridgeKind.Result; callId: number; d: Decided.Created } & CreatedFields)
    | ({ kind: BridgeKind.Result; callId: number; d: Decided.Asserted } & AssertedFields);

export type DialogToBackground =
    | { kind: DialogKind.Hello; token: string }
    | { kind: DialogKind.Alive | DialogKind.Rendered | DialogKind.Armed | DialogKind.Disarmed }
    | {
          kind: DialogKind.Decide;
          action: DialogAction;
          trusted: boolean;
          focused: boolean;
          selection?: {
              candidateIndex?: number;
              dbIndex?: number;
              groupIndex?: number;
              mode?: SelectionMode;
              existingIndex?: number;
          };
      };

export type BackgroundToDialog =
    | {
          kind: DialogKind.Context;
          op: Op;
          origin: string;
          rpId: string;
          idn: boolean;
          rpNameDisplay: string;
          userNameDisplay: string;
          userDisplayNameDisplay: string;
          timeoutMs: number;
          uv: Uv;
          excluded: boolean;
          conditional?: boolean;
          passwordsAvailable?: boolean;
          candidates?: Record<string, unknown>[];
          databases?: Record<string, unknown>[];
          groups?: Record<string, unknown>[];
          existingEntries?: Record<string, unknown>[];
          defaultExistingIndex?: number;
      }
    | { kind: DialogKind.State; phase: DialogPhase; errorCode?: string };

// ---- public parsers -----------------------------------------------------------------------------

// Each parser returns the validated message as a fresh plain object, or null.
export function parseMainToIsolated(value: unknown): MainToIsolated | null {
    return parseTagged(value, "k", MAIN_TO_ISOLATED) as MainToIsolated | null;
}

export function parseIsolatedToMain(value: unknown): IsolatedToMain | null {
    return parseTagged(value, "k", ISOLATED_TO_MAIN) as IsolatedToMain | null;
}

export function parseIsolatedToBackground(value: unknown): IsolatedToBackground | null {
    return parseTagged(value, "kind", ISOLATED_TO_BACKGROUND) as IsolatedToBackground | null;
}

export function parseBackgroundToIsolated(value: unknown): BackgroundToIsolated | null {
    return parseTagged(value, "kind", BACKGROUND_TO_ISOLATED) as BackgroundToIsolated | null;
}

export function parseDialogToBackground(value: unknown): DialogToBackground | null {
    return parseTagged(value, "kind", DIALOG_TO_BACKGROUND) as DialogToBackground | null;
}

export function parseBackgroundToDialog(value: unknown): BackgroundToDialog | null {
    return parseTagged(value, "kind", BACKGROUND_TO_DIALOG) as BackgroundToDialog | null;
}
