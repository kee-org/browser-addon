// Removes a passkey for the toolbar popup (F5). Pure: the sessions, the transport, the random bytes and the
// database refresh are injected, so this module never imports the Kee singleton. passkeyDeps.ts wires the
// real ones. The session is the admitted passkey session that serves the entry's database (F-10).

import { KeeLog } from "../../common/Logger";
import { base64urlDecode } from "../../passkeys/base64url";
import { PasskeyErrorCode } from "../../passkeys/errors";
import { CREDENTIAL_ID_MAX_BYTES } from "../../passkeys/constants";
import { removePasskeyRpc, type RpcSend, type SessionLike } from "./passkeyRpc";

export type RemovePasskeyMode = "passkey" | "entry";

// What the popup sends. Nothing here is logged: the uuid and the credential id are identifiers of the user's data.
export interface RemovePasskeyCommand {
    entryUuid: string;
    dbFileName: string;
    credentialId: string;
    mode: RemovePasskeyMode;
}

export type RemovePasskeyResult = { ok: true } | { ok: false; code: PasskeyErrorCode };

export interface RemovePasskeyDeps {
    // The admitted passkey session that serves this database, or undefined when there is none.
    sessionFor(dbFileName: string): SessionLike | undefined;
    send: RpcSend;
    random(length: number): Uint8Array;
    // base64url without padding (the request id format).
    encode(bytes: Uint8Array): string;
    // Runs after a successful removal, so the entry lists and search reflect it.
    refresh(): void;
}

const UUID_MAX_CHARS = 64;
const DB_NAME_MAX_CHARS = 512;
const REQUEST_ID_BYTES = 16;

// Checks the shape of a popup request before anything is sent. Total: any input is accepted.
export function isRemovePasskeyCommand(value: unknown): value is RemovePasskeyCommand {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return (
        typeof v.entryUuid === "string" && v.entryUuid.length > 0 && v.entryUuid.length <= UUID_MAX_CHARS &&
        typeof v.dbFileName === "string" && v.dbFileName.length > 0 && v.dbFileName.length <= DB_NAME_MAX_CHARS &&
        typeof v.credentialId === "string" && base64urlDecode(v.credentialId, 1, CREDENTIAL_ID_MAX_BYTES) !== null &&
        (v.mode === "passkey" || v.mode === "entry")
    );
}

export async function removePasskey(deps: RemovePasskeyDeps, command: unknown): Promise<RemovePasskeyResult> {
    if (!isRemovePasskeyCommand(command)) {
        return { ok: false, code: PasskeyErrorCode.InvalidArgument };
    }
    const session = deps.sessionFor(command.dbFileName);
    if (!session) {
        KeeLog.debug("passkey removal: no admitted passkey session serves this database");
        return { ok: false, code: PasskeyErrorCode.NotFound };
    }
    const outcome = await removePasskeyRpc(deps.send, session, {
        requestId: deps.encode(deps.random(REQUEST_ID_BYTES)),
        dbFileName: command.dbFileName,
        entryUuid: command.entryUuid,
        credentialId: command.credentialId,
        mode: command.mode
    });
    if ("code" in outcome) {
        KeeLog.debug(`passkey removal (${command.mode}) failed: ${outcome.code}`);
        return { ok: false, code: outcome.code };
    }
    KeeLog.debug(`passkey removal (${command.mode}) done`);
    deps.refresh();
    return { ok: true };
}
