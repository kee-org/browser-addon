// F5: the popup's request/answer for "Remove passkey", and the message each answer shows.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    deliverRemovePasskeyResult,
    removePasskeyMessageKey,
    announceRemoval,
    removalNotice,
    requestPasskeyRemoval
} from "../popup/removePasskeyFlow";
import type { AddonMessage } from "../common/AddonMessage";
import { Action } from "../common/Action";

const COMMAND = { entryUuid: "ZW50cnktMDAx", dbFileName: "a.kdbx", credentialId: "AAECAwQ", mode: "entry" as const };

afterEach(() => {
    vi.useRealTimers();
});

describe("requestPasskeyRemoval", () => {
    it("sends RemovePasskey with the command and resolves with the delivered answer", async () => {
        const send = vi.fn();
        const pending = requestPasskeyRemoval(COMMAND, send);
        expect(send).toHaveBeenCalledWith({ action: Action.RemovePasskey, removePasskey: COMMAND } as AddonMessage);
        expect(deliverRemovePasskeyResult({ ok: false, code: "PASSKEY_DB_LOCKED" })).toBe(true);
        expect(await pending).toEqual({ ok: false, code: "PASSKEY_DB_LOCKED" });
    });

    it("resolves undefined when no answer comes in time", async () => {
        vi.useFakeTimers();
        const pending = requestPasskeyRemoval(COMMAND, vi.fn(), 1000);
        vi.advanceTimersByTime(1000);
        expect(await pending).toBeUndefined();
    });

    it("resolves undefined when the message cannot be sent", async () => {
        const send = vi.fn(() => {
            throw new Error("port closed");
        });
        expect(await requestPasskeyRemoval(COMMAND, send)).toBeUndefined();
    });

    it("reports no waiting request when nothing is asked for", () => {
        expect(deliverRemovePasskeyResult({ ok: true })).toBe(false);
    });
});

describe("removePasskeyMessageKey", () => {
    it.each([
        [{ ok: true }, "passkey", "passkey_removed"],
        [{ ok: true }, "entry", "passkey_moved_to_recycle_bin"],
        [{ ok: false, code: "PASSKEY_DB_LOCKED" }, "passkey", "passkey_remove_error_locked"],
        [{ ok: false, code: "PASSKEY_DB_NOT_WRITABLE" }, "passkey", "passkey_remove_error_read_only"],
        [{ ok: false, code: "PASSKEY_INVALID_ARGUMENT" }, "entry", "passkey_remove_error_recycle_off"],
        [{ ok: false, code: "PASSKEY_INVALID_ARGUMENT" }, "passkey", "passkey_remove_error_generic"],
        [{ ok: false, code: "PASSKEY_NOT_FOUND" }, "passkey", "passkey_remove_error_not_found"],
        [{ ok: false, code: "PASSKEY_STORAGE_FAILED" }, "entry", "passkey_remove_error_generic"],
        [{ ok: false }, "passkey", "passkey_remove_error_generic"],
        [undefined, "entry", "passkey_remove_error_generic"]
    ] as const)("maps %j for %s to %s", (answer, mode, key) => {
        expect(removePasskeyMessageKey(answer as any, mode)).toBe(key);
    });
});

describe("announceRemoval", () => {
    it("F5: keeps the outcome at popup level, so it survives the passkey panel being removed by the refresh", () => {
        announceRemoval({ ok: true }, "passkey");
        expect(removalNotice.value).toEqual({ key: "passkey_removed", ok: true });
        announceRemoval({ ok: false, code: "PASSKEY_DB_LOCKED" }, "entry");
        expect(removalNotice.value).toEqual({ key: "passkey_remove_error_locked", ok: false });
        announceRemoval(undefined, "passkey");
        expect(removalNotice.value).toEqual({ key: "passkey_remove_error_generic", ok: false });
    });
});
