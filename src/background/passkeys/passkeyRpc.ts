// Client side of the three passkey RPCs (PASSKEYS_PLAN 14.2, 15.2, 15.3). Pure: the transport is
// injected as `send`, so tests use fakes and the real JSON-RPC client is passed in by passkeyDeps.ts.
//
// Every reply is validated by shape before use. A reply that does not match is treated as an error
// (PASSKEY_INTERNAL), never partly used. Server strings are length-limited here; display sanitising
// happens in dialogContext.ts.

import { base64urlDecode, bytesEqual } from "../../passkeys/base64url";
import { passkeyErrorCodeOf, PasskeyErrorCode } from "../../passkeys/errors";
import { CREDENTIAL_ID_MAX_BYTES, LIST_MAX_ENTRIES, RESULT_BLOB_MAX_BYTES } from "../../passkeys/constants";
import type {
    CreatePasskeyRequest,
    CreatePasskeyResponse,
    FindPasskeysRequest,
    FindPasskeysResponse,
    GetPasskeyAssertionRequest,
    GetPasskeyAssertionResponse,
    PasskeyDbInfo,
    PasskeyInfo
} from "../../common/model/PasskeyDTOs";

// The session manager object that answered is remembered with each result (F-10).
export interface SessionLike {
    features(): string[];
}

// Sends one JSON-RPC call to one session. Resolves to the raw session responses (see kprpcClient).
export type RpcSend = (session: SessionLike, method: string, params: unknown[]) => Promise<SessionReply[]>;

export interface SessionReply {
    resultWrapper?: { result?: unknown; error?: { message?: unknown } | null };
}

export type RpcOutcome<T> = { ok: true; value: T } | { ok: false; code: PasskeyErrorCode };

const MAX_STRING = 512;
const MAX_ID_CHARS = 1400;
const MAX_UUID_CHARS = 64;

const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isNullableStr = (v: unknown, max: number): boolean => v === null || v === undefined || isStr(v, max);

// Returns the reply's result, or the passkey error code when the reply is an error or is missing.
export function resultOf(reply: SessionReply | undefined): { result: unknown } | { code: PasskeyErrorCode } {
    if (!reply || typeof reply !== "object" || !reply.resultWrapper) return { code: PasskeyErrorCode.Internal };
    const error = reply.resultWrapper.error;
    if (error) {
        return { code: passkeyErrorCodeOf(error.message) ?? PasskeyErrorCode.Internal };
    }
    return { result: reply.resultWrapper.result };
}

async function callOne(
    send: RpcSend,
    session: SessionLike,
    method: string,
    params: unknown[]
): Promise<{ ok: true; value: unknown } | { ok: false; code: PasskeyErrorCode }> {
    let replies: SessionReply[];
    try {
        replies = await send(session, method, params);
    } catch {
        return { ok: false, code: PasskeyErrorCode.Internal };
    }
    const r = resultOf(replies?.[0]);
    return "code" in r ? { ok: false, code: r.code } : { ok: true, value: r.result };
}

// ---- FindPasskeys ------------------------------------------------------------------------------

export interface TaggedPasskey {
    info: PasskeyInfo;
    session: SessionLike;
}

export interface TaggedDatabase {
    info: PasskeyDbInfo;
    session: SessionLike;
}

export interface FindOutcome {
    passkeys: TaggedPasskey[];
    databases: TaggedDatabase[];
}

function isPasskeyInfo(v: unknown, rpId: string): v is PasskeyInfo {
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    if (!isStr(o.entryUuid, MAX_UUID_CHARS) || !isStr(o.dbFileName, MAX_STRING) || !isStr(o.dbName, MAX_STRING)) return false;
    if (!isStr(o.groupPath, MAX_STRING) || !isStr(o.title, MAX_STRING) || !isStr(o.username, MAX_STRING)) return false;
    if (!isStr(o.credentialId, MAX_ID_CHARS) || !base64urlDecode(o.credentialId, 1, CREDENTIAL_ID_MAX_BYTES)) return false;
    if (o.rpId !== rpId) return false;
    return isNullableStr(o.createdAt, 40) && isNullableStr(o.lastUsedAt, 40) && typeof o.backupEligible === "boolean";
}

function isPasskeyDbInfo(v: unknown): v is PasskeyDbInfo {
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    return isStr(o.dbFileName, MAX_STRING) && isStr(o.dbName, MAX_STRING) && typeof o.canCreate === "boolean";
}

function listOfValid<T>(v: unknown, check: (x: unknown) => x is T): T[] | null {
    if (!Array.isArray(v) || v.length > LIST_MAX_ENTRIES) return null;
    return v.every(check) ? (v as T[]) : null;
}

// Reads the FindPasskeys reply. Returns null for any shape problem.
export function readFindResult(value: unknown, rpId: string): FindPasskeysResponse | null {
    if (!value || typeof value !== "object") return null;
    const o = value as Record<string, unknown>;
    const passkeys = listOfValid(o.passkeys, (x): x is PasskeyInfo => isPasskeyInfo(x, rpId));
    const databases = listOfValid(o.databases, isPasskeyDbInfo);
    return passkeys && databases ? { passkeys, databases } : null;
}

// Asks every passkey-capable session. A session that reports an error contributes nothing, but a
// PASSKEY_RPID_INVALID from any session fails the whole lookup (F-11).
export async function findPasskeysRpc(
    send: RpcSend,
    sessions: SessionLike[],
    req: FindPasskeysRequest
): Promise<RpcOutcome<FindOutcome>> {
    const outcome: FindOutcome = { passkeys: [], databases: [] };
    for (const session of sessions) {
        const r = await callOne(send, session, "FindPasskeys", [req]);
        if ("code" in r) {
            if (r.code === PasskeyErrorCode.RpIdInvalid) return { ok: false, code: r.code };
            continue;
        }
        const body = readFindResult(r.value, req.rpId);
        if (!body) continue;
        outcome.passkeys.push(...body.passkeys.map(info => ({ info, session })));
        outcome.databases.push(...body.databases.map(info => ({ info, session })));
    }
    return { ok: true, value: outcome };
}

// ---- CreatePasskey -----------------------------------------------------------------------------

function isCreateResponse(v: unknown): v is CreatePasskeyResponse {
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    return (
        isStr(o.credentialId, MAX_ID_CHARS) &&
        isStr(o.attestationObject, Math.ceil((RESULT_BLOB_MAX_BYTES * 4) / 3) + 4) &&
        isStr(o.entryUuid, MAX_UUID_CHARS) &&
        isStr(o.dbFileName, MAX_STRING)
    );
}

export async function createPasskeyRpc(
    send: RpcSend,
    session: SessionLike,
    req: CreatePasskeyRequest
): Promise<RpcOutcome<CreatePasskeyResponse>> {
    const r = await callOne(send, session, "CreatePasskey", [req]);
    if ("code" in r) return { ok: false, code: r.code };
    if (!isCreateResponse(r.value)) return { ok: false, code: PasskeyErrorCode.Internal };
    return { ok: true, value: r.value };
}

// ---- GetPasskeyAssertion -----------------------------------------------------------------------

function isAssertResponse(v: unknown): v is GetPasskeyAssertionResponse {
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    return (
        isStr(o.credentialId, MAX_ID_CHARS) &&
        isStr(o.authenticatorData, MAX_ID_CHARS) &&
        isStr(o.signature, MAX_ID_CHARS) &&
        isNullableStr(o.userHandle, MAX_ID_CHARS)
    );
}

export async function getPasskeyAssertionRpc(
    send: RpcSend,
    session: SessionLike,
    req: GetPasskeyAssertionRequest
): Promise<RpcOutcome<GetPasskeyAssertionResponse>> {
    const r = await callOne(send, session, "GetPasskeyAssertion", [req]);
    if ("code" in r) return { ok: false, code: r.code };
    if (!isAssertResponse(r.value)) return { ok: false, code: PasskeyErrorCode.Internal };
    return { ok: true, value: r.value };
}

// Compares two credential ids on their decoded bytes (SI-19b, F-14). Non-canonical spellings
// (padding, standard base64 characters, whitespace) do not decode and therefore never match.
export function sameCredentialId(a: string, b: string): boolean {
    const x = base64urlDecode(a, 1, CREDENTIAL_ID_MAX_BYTES);
    const y = base64urlDecode(b, 1, CREDENTIAL_ID_MAX_BYTES);
    return x !== null && y !== null && bytesEqual(x, y);
}
