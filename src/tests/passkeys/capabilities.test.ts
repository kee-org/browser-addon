// The capabilities cache (V2-C2). Pure: the transport and the session list are fakes, so the Kee singleton
// is never loaded. The cache is keyed by session object and never throws to its caller.
import { describe, expect, it, vi } from "vitest";
import { capabilitiesFor, refreshPasskeyCapabilities } from "../../background/passkeys/capabilities";
import type { RpcSend, SessionLike } from "../../background/passkeys/passkeyRpc";

const sessionOf = (name: string): SessionLike & { name: string } => ({ name, features: () => ["KPRPC_FEATURE_PASSKEYS"] });

// Answers GetPasskeyCapabilities per session: `replies` maps a session name to a result, or to an error message.
function sendFor(replies: Record<string, { result?: unknown; error?: string } | "throw">): RpcSend {
    return async (session: SessionLike) => {
        const name = (session as SessionLike & { name: string }).name;
        const reply = replies[name];
        if (reply === "throw") throw new Error("transport failed");
        if (reply.error !== undefined) return [{ resultWrapper: { error: { message: reply.error } } }];
        return [{ resultWrapper: { result: reply.result } }];
    };
}

describe("passkey capabilities cache (V2-C2)", () => {
    it("V2-C2: a refresh stores the reply for that session", async () => {
        const a = sessionOf("a");
        const send = sendFor({ a: { result: { userVerification: ["pin"], algorithms: [-7] } } });
        await refreshPasskeyCapabilities(send, () => [a]);
        expect(capabilitiesFor(a)).toEqual({ userVerification: ["pin"], algorithms: [-7] });
    });

    it("V2-C2: a missing capability member is stored as its default", async () => {
        const a = sessionOf("a");
        await refreshPasskeyCapabilities(sendFor({ a: { result: {} } }), () => [a]);
        expect(capabilitiesFor(a)).toEqual({ userVerification: [], algorithms: [-7] });
    });

    it("V2-C2: a failed refresh deletes the session's earlier entry (not available)", async () => {
        const a = sessionOf("a");
        await refreshPasskeyCapabilities(sendFor({ a: { result: {} } }), () => [a]);
        expect(capabilitiesFor(a)).toBeDefined();
        await refreshPasskeyCapabilities(sendFor({ a: { error: "PASSKEY_FEATURE_MISSING: not advertised" } }), () => [a]);
        expect(capabilitiesFor(a)).toBeUndefined();
    });

    it("V2-C2: a wrong-typed reply deletes the session's entry", async () => {
        const a = sessionOf("a");
        await refreshPasskeyCapabilities(sendFor({ a: { result: {} } }), () => [a]);
        await refreshPasskeyCapabilities(sendFor({ a: { result: { algorithms: ["-7"] } } }), () => [a]);
        expect(capabilitiesFor(a)).toBeUndefined();
    });

    it("V2-C2: a transport that throws never throws to the caller, and leaves the session not available", async () => {
        const a = sessionOf("a");
        await expect(refreshPasskeyCapabilities(sendFor({ a: "throw" }), () => [a])).resolves.toBeUndefined();
        expect(capabilitiesFor(a)).toBeUndefined();
    });

    it("V2-C2: a session list that throws never throws to the caller", async () => {
        const send = vi.fn(sendFor({}));
        await expect(
            refreshPasskeyCapabilities(send, () => {
                throw new Error("no sessions");
            })
        ).resolves.toBeUndefined();
        expect(send).not.toHaveBeenCalled();
    });

    it("V2-C2: each listed session is asked once, and a session not listed is not asked", async () => {
        const a = sessionOf("a");
        const b = sessionOf("b");
        const send = vi.fn(sendFor({ a: { result: {} }, b: { result: {} } }));
        await refreshPasskeyCapabilities(send, () => [a]);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe(a);
        expect(send.mock.calls[0][1]).toBe("GetPasskeyCapabilities");
        expect(capabilitiesFor(b)).toBeUndefined();
    });

    it("V2-C2: the cache is keyed by session object, so two sessions with the same name are kept apart", async () => {
        const first = sessionOf("same");
        const second = sessionOf("same");
        await refreshPasskeyCapabilities(sendFor({ same: { result: { algorithms: [-7] } } }), () => [first]);
        expect(capabilitiesFor(first)).toBeDefined();
        expect(capabilitiesFor(second)).toBeUndefined();
    });

    it("V2-C2: capabilitiesFor returns undefined for a value that is not a session object", () => {
        expect(capabilitiesFor(null as never)).toBeUndefined();
        expect(capabilitiesFor("session" as never)).toBeUndefined();
    });
});
