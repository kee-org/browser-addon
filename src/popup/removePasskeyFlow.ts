// "Remove passkey" support for the popup (F5). Plain functions so the Vue component only wires them up.
// The background answers with removePasskeyResult on the popup's port (see messageHandlers.ts).
import { ref } from "vue";
import type { AddonMessage } from "../common/AddonMessage";
import { Action } from "../common/Action";

// The result of the last removal, shown by the popup itself (App.vue), not by the entry's passkey panel: a successful
// removal refreshes the databases, which removes the panel (and anything it shows) as soon as the entry has no passkey.
export const removalNotice = ref<{ key: string; ok: boolean } | null>(null);

export type RemovePasskeyMode = "passkey" | "entry";

export interface RemovePasskeyCommand {
    entryUuid: string;
    dbFileName: string;
    credentialId: string;
    mode: RemovePasskeyMode;
}

export interface RemovePasskeyAnswer {
    ok: boolean;
    code?: string;
}

// A removal is a write to a KeePass database, which may wait for the user, so the wait is longer than the lookups'.
export const REMOVE_PASSKEY_TIMEOUT_MS = 20000;

let waiting: { done: (answer: RemovePasskeyAnswer | undefined) => void } | undefined;

/** Asks the background to remove the passkey. Resolves with undefined when no answer comes in time. */
export function requestPasskeyRemoval(
    command: RemovePasskeyCommand,
    send: (msg: AddonMessage) => void,
    timeoutMs: number = REMOVE_PASSKEY_TIMEOUT_MS
): Promise<RemovePasskeyAnswer | undefined> {
    return new Promise<RemovePasskeyAnswer | undefined>(resolve => {
        const request = {
            done: (answer: RemovePasskeyAnswer | undefined) => {
                clearTimeout(timer);
                if (waiting === request) waiting = undefined;
                resolve(answer);
            }
        };
        // Only one removal is waited for at a time. An older one gives up now.
        waiting?.done(undefined);
        const timer = setTimeout(() => request.done(undefined), timeoutMs);
        waiting = request;
        try {
            send({ action: Action.RemovePasskey, removePasskey: command } as AddonMessage);
        } catch (e) {
            request.done(undefined);
        }
    });
}

/** Called with every removePasskeyResult the popup receives. */
export function deliverRemovePasskeyResult(answer: RemovePasskeyAnswer): boolean {
    if (!waiting) return false;
    waiting.done(answer);
    return true;
}

/** Shows the outcome of a removal attempt at popup level. */
export function announceRemoval(answer: RemovePasskeyAnswer | undefined, mode: RemovePasskeyMode): void {
    removalNotice.value = { key: removePasskeyMessageKey(answer, mode), ok: answer?.ok === true };
}

/** The i18n key of the message to show after a removal attempt. */
export function removePasskeyMessageKey(answer: RemovePasskeyAnswer | undefined, mode: RemovePasskeyMode): string {
    if (answer?.ok) {
        return mode === "entry" ? "passkey_moved_to_recycle_bin" : "passkey_removed";
    }
    switch (answer?.code) {
        case "PASSKEY_DB_LOCKED":
            return "passkey_remove_error_locked";
        case "PASSKEY_DB_NOT_WRITABLE":
            return "passkey_remove_error_read_only";
        case "PASSKEY_INVALID_ARGUMENT":
            // The server refuses mode "entry" when the recycle bin is turned off.
            return mode === "entry" ? "passkey_remove_error_recycle_off" : "passkey_remove_error_generic";
        case "PASSKEY_NOT_FOUND":
            return "passkey_remove_error_not_found";
        default:
            return "passkey_remove_error_generic";
    }
}
