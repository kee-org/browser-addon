// V2 extension rules for the passkey RPC readers (V2-C2 capabilities and alg, V2-C4 extra members,
// V2-C5 error codes). Every reply goes through the JSON text layer a real client sees.
import { describe, expect, it, vi } from "vitest";
import {
    createPasskeyRpc,
    findPasskeysRpc,
    getPasskeyAssertionRpc,
    getPasskeyCapabilitiesRpc,
    readFindResult,
    SUPPORTED_ALGORITHMS,
    type RpcSend,
    type SessionLike
} from "../../background/passkeys/passkeyRpc";
import { PasskeyErrorCode } from "../../passkeys/errors";
import { buildHarness, bridgeSender, fakePort, bytesOf, enc, goodHints, createOpts, getOpts, settle } from "./harness/backgroundHarness";

const RP = "login.example.com";
const CRED = "AAECAw"; // four bytes, base64url, no padding
const session: SessionLike = { features: () => ["KPRPC_FEATURE_PASSKEYS", "KPRPC_FEATURE_DTO_V2_R2"] };

// A reply as the reader sees it, after JSON text has been parsed (a real client never hands over objects).
const wire = (text: string): unknown => JSON.parse(text);

function passkey(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        entryUuid: "22222222222222222222222222222222",
        dbFileName: "/db/a.kdbx",
        dbName: "A",
        groupPath: "Root",
        title: "Example",
        username: "alice",
        credentialId: CRED,
        rpId: RP,
        createdAt: null,
        lastUsedAt: null,
        backupEligible: true,
        alg: -7,
        ...overrides
    };
}

function database(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { dbFileName: "/db/a.kdbx", dbName: "A", canCreate: true, ...overrides };
}

// A send that answers every call with one reply. The reply is a result or an error message.
function replying(result: unknown, errorMessage?: string): RpcSend {
    return async () => [{ resultWrapper: errorMessage !== undefined ? { error: { message: errorMessage } } : { result } }];
}

const findRequest = { rpId: RP, origin: `https://${RP}`, credentialIds: null, dbFileName: null };

describe("V2-C4: an unknown response member is ignored", () => {
    it("V2-C4: an extra member in a FindPasskeys reply is accepted", () => {
        const reply = wire(JSON.stringify({ passkeys: [passkey()], databases: [database()], futureMember: { items: [1, 2] } }));
        const read = readFindResult(reply, RP);
        expect(read).not.toBeNull();
        expect(read.passkeys).toHaveLength(1);
        expect(read.databases).toHaveLength(1);
    });

    it("V2-C4: an extra member inside a passkeys[] item is accepted", () => {
        const reply = wire(JSON.stringify({ passkeys: [passkey({ futureMember: "x" })], databases: [] }));
        const read = readFindResult(reply, RP);
        expect(read).not.toBeNull();
        expect(read.passkeys).toHaveLength(1);
    });

    it("V2-C4: an extra member inside a databases[] item is accepted", () => {
        const reply = wire(JSON.stringify({ passkeys: [], databases: [database({ futureMember: 3 })] }));
        const read = readFindResult(reply, RP);
        expect(read).not.toBeNull();
        expect(read.databases).toHaveLength(1);
    });

    it("V2-C4: an extra member in a CreatePasskey reply is accepted", async () => {
        const reply = wire(
            JSON.stringify({ credentialId: CRED, attestationObject: "AAEC", entryUuid: "22222222222222222222222222222222", dbFileName: "/db/a.kdbx", futureMember: true })
        );
        const outcome = await createPasskeyRpc(replying(reply), session, {} as never);
        expect(outcome).toMatchObject({ ok: true, value: { credentialId: CRED } });
    });

    it("V2-C4: an extra member in a GetPasskeyAssertion reply is accepted", async () => {
        const reply = wire(
            JSON.stringify({ credentialId: CRED, authenticatorData: "AAEC", signature: "AAEC", userHandle: null, credentialPublicKey: "AAEC", futureMember: 0 })
        );
        const outcome = await getPasskeyAssertionRpc(replying(reply), session, {} as never);
        expect(outcome).toMatchObject({ ok: true, value: { signature: "AAEC" } });
    });

    it("V2-C4: an extra member in a GetPasskeyCapabilities reply is accepted", async () => {
        const reply = wire(JSON.stringify({ userVerification: [], algorithms: [-7], futureMember: "x" }));
        const outcome = await getPasskeyCapabilitiesRpc(replying(reply), session);
        expect(outcome).toEqual({ ok: true, value: { userVerification: [], algorithms: [-7] } });
    });
});

describe("V2-C2: alg and userVerification on the find reply", () => {
    it("V2-C2: a passkey without alg makes the whole reply invalid", () => {
        const withoutAlg = passkey();
        delete withoutAlg.alg;
        expect(readFindResult({ passkeys: [withoutAlg], databases: [] }, RP)).toBeNull();
    });

    it("V2-C2: alg must be a number; a string is an invalid reply", () => {
        expect(readFindResult({ passkeys: [passkey({ alg: "-7" })], databases: [] }, RP)).toBeNull();
    });

    it("V2-C2: a passkey with alg -8 is still read (create's exclude check needs it)", () => {
        const read = readFindResult({ passkeys: [passkey({ alg: -8 }), passkey({ entryUuid: "3".repeat(32) })], databases: [database()] }, RP);
        expect(read.passkeys.map(p => p.alg)).toEqual([-8, -7]);
        expect(read.databases).toHaveLength(1);
    });

    it("V2-C2: a passkey with alg -7 is kept", () => {
        expect(SUPPORTED_ALGORITHMS).toEqual([-7]);
        expect(readFindResult({ passkeys: [passkey()], databases: [] }, RP).passkeys).toHaveLength(1);
    });

    it("V2-C2: findPasskeysRpc passes a non-ES256 passkey on; only the get path drops it", async () => {
        const outcome = await findPasskeysRpc(replying({ passkeys: [passkey({ alg: -257 })], databases: [database()] }), [session], findRequest);
        expect(outcome).toMatchObject({ ok: true });
        if (!outcome.ok) throw new Error("unreachable");
        expect(outcome.value.passkeys.map(p => p.info.alg)).toEqual([-257]);
        expect(outcome.value.databases).toHaveLength(1);
    });

    it("V2-C2: a database is not dropped for its algorithms", () => {
        const read = readFindResult({ passkeys: [], databases: [database({ userVerification: ["pin"] })] }, RP);
        expect(read.databases).toHaveLength(1);
    });

    it("V2-C2: a missing userVerification on a database is read as []", () => {
        const read = readFindResult({ passkeys: [], databases: [database()] }, RP);
        expect(read.databases[0].userVerification).toEqual([]);
    });

    it("V2-C2: a userVerification string array is kept as sent", () => {
        const read = readFindResult({ passkeys: [], databases: [database({ userVerification: ["pin", "fingerprint"] })] }, RP);
        expect(read.databases[0].userVerification).toEqual(["pin", "fingerprint"]);
    });

    it.each([["a string", "x"], ["an array of numbers", [1]], ["null", null], ["an object", {}]])(
        "V2-C2: a userVerification that is %s is an invalid reply",
        (_name, value) => {
            expect(readFindResult({ passkeys: [], databases: [database({ userVerification: value })] }, RP)).toBeNull();
        }
    );
});

describe("V2-C2: GetPasskeyCapabilities", () => {
    it("V2-C2: sends the method with no parameters", async () => {
        const send = vi.fn(replying({ userVerification: [], algorithms: [-7] }));
        await getPasskeyCapabilitiesRpc(send, session);
        expect(send).toHaveBeenCalledWith(session, "GetPasskeyCapabilities", []);
    });

    it("V2-C2: missing members default to no user verification and [-7]", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying({}), session);
        expect(outcome).toEqual({ ok: true, value: { userVerification: [], algorithms: [-7] } });
    });

    it("V2-C2: present members are returned as the server sent them", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying({ userVerification: ["pin"], algorithms: [-7, -257] }), session);
        expect(outcome).toEqual({ ok: true, value: { userVerification: ["pin"], algorithms: [-7, -257] } });
    });

    it("V2-C2: userVerification as a string is an invalid reply (PASSKEY_INTERNAL)", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying({ userVerification: "x" }), session);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("V2-C2: algorithms as strings is an invalid reply (PASSKEY_INTERNAL)", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying({ algorithms: ["-7"] }), session);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("V2-C2: a null result is an invalid reply (PASSKEY_INTERNAL)", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying(null), session);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("V2-C2: a session error with a known code keeps that code", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying(null, "PASSKEY_FEATURE_MISSING: not advertised"), session);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.FeatureMissing });
    });
});

describe("V2-C5: server error codes", () => {
    it("V2-C5: an unknown server error code maps to PASSKEY_INTERNAL", async () => {
        const outcome = await getPasskeyCapabilitiesRpc(replying(null, "PASSKEY_SOMETHING_NEW: a future code"), session);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("V2-C5: PASSKEY_SIGNATURE_INVALID from a server maps to PASSKEY_INTERNAL, never to the extension's own signature code", async () => {
        const outcome = await createPasskeyRpc(replying(null, "PASSKEY_SIGNATURE_INVALID: the signature did not verify"), session, {} as never);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });

    it("V2-C5: an error message with no PASSKEY_ code maps to PASSKEY_INTERNAL", async () => {
        const outcome = await getPasskeyAssertionRpc(replying(null, "something else broke"), session, {} as never);
        expect(outcome).toEqual({ ok: false, code: PasskeyErrorCode.Internal });
    });
});

describe("V2-C2: non-ES256 passkeys in PasskeyManager", () => {
    it("V2-C2: a get whose only matching passkey has alg -8 falls through with no consent window", async () => {
        const h = buildHarness({
            rpcSend: (async (_s: unknown, method: string) => {
                if (method === "FindPasskeys") {
                    return [{ resultWrapper: { result: { passkeys: [passkey({ alg: -8, credentialId: enc(bytesOf(32, 42)) })], databases: [] } } }];
                }
                throw new Error("must not be called");
            }) as any
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "get", opts: getOpts(), hints: goodHints() });
        await settle();
        expect(bridge.posted.filter(m => m.kind === "decision").at(-1)).toEqual({ kind: "decision", callId: 1, d: "fallthrough" });
        expect(h.windowsCreated).toHaveLength(0);
    });

    it("V2-C2: a create whose excluded credential has alg -8 is still an excluded hit, so the consent window opens", async () => {
        const excluded = enc(bytesOf(32, 42));
        const h = buildHarness({
            rpcSend: (async (_s: unknown, method: string) => {
                if (method === "FindPasskeys") {
                    return [
                        {
                            resultWrapper: {
                                result: {
                                    passkeys: [passkey({ alg: -8, credentialId: excluded })],
                                    databases: [{ dbFileName: "/db/a.kdbx", dbName: "A", canCreate: false }]
                                }
                            }
                        }
                    ];
                }
                throw new Error("must not be called");
            }) as any
        });
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts({ excludeIds: [excluded] }), hints: goodHints() });
        await settle();
        // The account already has a credential in the vault, whatever its algorithm: Kee claims the call
        // (no fall-through) and opens the consent window once the bridge confirms the claim.
        expect(bridge.posted.filter(m => m.kind === "decision" && m.d === "fallthrough")).toHaveLength(0);
        expect(bridge.posted.some(m => m.kind === "claim" && m.callId === 1)).toBe(true);
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        expect(h.windowsCreated).toHaveLength(1);
    });
});
