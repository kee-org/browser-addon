// F5: the background's passkey removal (removePasskey.ts) and its RPC reader (passkeyRpc.ts removePasskeyRpc).
// The sessions, transport, random bytes and refresh are fakes, so this runs without the Kee singleton.
import { describe, expect, it, vi } from "vitest";
import { removePasskey, isRemovePasskeyCommand, type RemovePasskeyDeps } from "../../background/passkeys/removePasskey";
import { removePasskeyRpc, type RpcSend, type SessionLike } from "../../background/passkeys/passkeyRpc";
import { PasskeyErrorCode } from "../../passkeys/errors";
import { base64urlEncode } from "../../passkeys/base64url";

const CRED = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"; // 32 bytes, base64url
const COMMAND = { entryUuid: "ZW50cnktMDAx", dbFileName: "/db/personal.kdbx", credentialId: CRED, mode: "passkey" as const };

// Each session is its own object, so a test can see which one a call went to (F-10).
const wsSession: SessionLike = { features: () => ["KPRPC_FEATURE_PASSKEYS"] };
const eventSession: SessionLike = { features: () => ["KPRPC_FEATURE_PASSKEYS"] };

function replying(...replies: unknown[]): RpcSend {
    return vi.fn(async () => replies as any[]);
}

function deps(overrides: Partial<RemovePasskeyDeps> = {}): RemovePasskeyDeps & { send: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn> } {
    return {
        sessionFor: vi.fn(() => wsSession),
        send: replying({ resultWrapper: { result: {} } }),
        random: (length: number) => new Uint8Array(length).fill(7),
        encode: base64urlEncode,
        refresh: vi.fn(),
        ...overrides
    } as any;
}

describe("isRemovePasskeyCommand", () => {
    it("accepts both modes", () => {
        expect(isRemovePasskeyCommand(COMMAND)).toBe(true);
        expect(isRemovePasskeyCommand({ ...COMMAND, mode: "entry" })).toBe(true);
    });

    it.each([
        ["no object", null],
        ["an unknown mode", { ...COMMAND, mode: "both" }],
        ["an empty entryUuid", { ...COMMAND, entryUuid: "" }],
        ["an entryUuid over 64 characters", { ...COMMAND, entryUuid: "e".repeat(65) }],
        ["an empty dbFileName", { ...COMMAND, dbFileName: "" }],
        ["a credentialId with padding", { ...COMMAND, credentialId: CRED + "=" }],
        ["a credentialId that is not base64url", { ...COMMAND, credentialId: "AA+/" }],
        ["a credentialId that is not a string", { ...COMMAND, credentialId: 5 }]
    ])("refuses %s", (_label, value) => {
        expect(isRemovePasskeyCommand(value)).toBe(false);
    });
});

describe("removePasskey", () => {
    it("refuses a malformed request without asking for a session or sending anything", async () => {
        const d = deps();
        const result = await removePasskey(d, { ...COMMAND, mode: "nope" });
        expect(result).toEqual({ ok: false, code: PasskeyErrorCode.InvalidArgument });
        expect(d.sessionFor).not.toHaveBeenCalled();
        expect(d.send).not.toHaveBeenCalled();
        expect(d.refresh).not.toHaveBeenCalled();
    });

    it("answers NotFound and sends nothing when no admitted passkey session serves the database", async () => {
        const d = deps({ sessionFor: vi.fn(() => undefined) });
        const result = await removePasskey(d, COMMAND);
        expect(result).toEqual({ ok: false, code: PasskeyErrorCode.NotFound });
        expect(d.sessionFor).toHaveBeenCalledWith("/db/personal.kdbx");
        expect(d.send).not.toHaveBeenCalled();
        expect(d.refresh).not.toHaveBeenCalled();
    });

    it("sends the RPC to the session that serves the database, with a 16-byte request id", async () => {
        const d = deps({ sessionFor: vi.fn(() => eventSession) });
        await removePasskey(d, { ...COMMAND, mode: "entry" });
        expect(d.send).toHaveBeenCalledTimes(1);
        const [session, method, params] = d.send.mock.calls[0];
        expect(session).toBe(eventSession);
        expect(method).toBe("RemovePasskey");
        expect(params).toEqual([
            {
                requestId: base64urlEncode(new Uint8Array(16).fill(7)),
                dbFileName: "/db/personal.kdbx",
                entryUuid: COMMAND.entryUuid,
                credentialId: CRED,
                mode: "entry"
            }
        ]);
    });

    it("refreshes the databases after a success, and only then", async () => {
        const d = deps();
        expect(await removePasskey(d, COMMAND)).toEqual({ ok: true });
        expect(d.refresh).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["PASSKEY_DB_LOCKED", PasskeyErrorCode.DbLocked],
        ["PASSKEY_DB_NOT_WRITABLE", PasskeyErrorCode.DbNotWritable],
        ["PASSKEY_INVALID_ARGUMENT", PasskeyErrorCode.InvalidArgument],
        ["PASSKEY_NOT_FOUND", PasskeyErrorCode.NotFound],
        ["PASSKEY_STORAGE_FAILED", PasskeyErrorCode.StorageFailed]
    ])("returns the server's %s and does not refresh", async (message, code) => {
        const d = deps({ send: replying({ resultWrapper: { error: { message: `${message}: refused` } } }) });
        expect(await removePasskey(d, COMMAND)).toEqual({ ok: false, code });
        expect(d.refresh).not.toHaveBeenCalled();
    });
});

describe("removePasskeyRpc (reply shape and codes)", () => {
    const req = { requestId: "AAAAAAAAAAAAAAAAAAAAAA", dbFileName: "/db/personal.kdbx", entryUuid: "e", credentialId: CRED, mode: "passkey" as const };

    it("accepts an empty object reply, and ignores extra members", async () => {
        expect(await removePasskeyRpc(replying({ resultWrapper: { result: {} } }), wsSession, req)).toEqual({ ok: true, value: undefined });
        expect(await removePasskeyRpc(replying({ resultWrapper: { result: { extra: 1 } } }), wsSession, req)).toEqual({ ok: true, value: undefined });
    });

    it.each([
        ["a null result", { resultWrapper: { result: null } }],
        ["an array result", { resultWrapper: { result: [] } }],
        ["a string result", { resultWrapper: { result: "done" } }],
        ["no reply", undefined],
        ["no result wrapper", {}]
    ])("treats %s as PASSKEY_INTERNAL", async (_label, reply) => {
        const outcome = await removePasskeyRpc(replying(reply), wsSession, req);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("maps a known server code and treats an unknown one as PASSKEY_INTERNAL", async () => {
        expect(await removePasskeyRpc(replying({ resultWrapper: { error: { message: "PASSKEY_DB_LOCKED: locked" } } }), wsSession, req))
            .toEqual({ ok: false, code: PasskeyErrorCode.DbLocked });
        expect(await removePasskeyRpc(replying({ resultWrapper: { error: { message: "PASSKEY_MADE_UP: x" } } }), wsSession, req))
            .toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("treats a failed transport as PASSKEY_INTERNAL", async () => {
        const send: RpcSend = vi.fn(async () => {
            throw new Error("socket closed");
        });
        expect(await removePasskeyRpc(send, wsSession, req)).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });
});
