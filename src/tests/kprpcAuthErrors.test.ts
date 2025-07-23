// KeePassRPC reports several different problems as AUTH_FAILED (and two as AUTH_EXPIRED).
// Kee tells the user which one happened and only discards its stored key when that helps.
import { describe, expect, it, vi } from "vitest";

vi.mock("../background/KF", () => ({ kee: {} }));
vi.mock("../background/AccountManager", () => ({ accountManager: { featureEnabledMultiSessionTypes: false } }));

const { kprpcClient } = await import("../background/kprpcClient");
const { classifyAuthFailure } = await import("../background/kprpcAuthErrors");

// The exact sentences KeePassRPC sends in messageParams[0]
const THROTTLED = "Too many unsuccessful pairing attempts. Try again in 42 seconds.";
const STORED_KEY_NOT_FOUND =
    "Stored key not found - Caused by changed Firefox profile or KeePass instance; changed OS user credentials; or KeePass config file may be corrupt";
const USERNAME_MISMATCH = "Username mismatch - KeePass config file is probably corrupt";

describe("classifyAuthFailure", () => {
    it("recognises throttling and its delay", () => {
        expect(classifyAuthFailure([THROTTLED])).toEqual({ reason: "THROTTLED", retryAfterSeconds: 42 });
        expect(classifyAuthFailure(["Too many unsuccessful pairing attempts. Try again in 1 seconds."]))
            .toEqual({ reason: "THROTTLED", retryAfterSeconds: 1 });
    });

    it("recognises the other reasons", () => {
        expect(classifyAuthFailure([STORED_KEY_NOT_FOUND]).reason).toBe("STORED_KEY_NOT_FOUND");
        expect(classifyAuthFailure([USERNAME_MISMATCH]).reason).toBe("USERNAME_MISMATCH");
        expect(classifyAuthFailure(["Keys do not match"]).reason).toBe("KEYS_MISMATCH");
        expect(classifyAuthFailure(["Key challenge not started"]).reason).toBe("CHALLENGE_NOT_STARTED");
        expect(classifyAuthFailure(["Not authorised"]).reason).toBe("NOT_AUTHORISED");
    });

    it("falls back to UNKNOWN for missing or unexpected reasons", () => {
        expect(classifyAuthFailure(undefined).reason).toBe("UNKNOWN");
        expect(classifyAuthFailure(null).reason).toBe("UNKNOWN");
        expect(classifyAuthFailure([]).reason).toBe("UNKNOWN");
        expect(classifyAuthFailure([7]).reason).toBe("UNKNOWN");
        expect(classifyAuthFailure(["Something new"]).reason).toBe("UNKNOWN");
    });
});

const proto = kprpcClient.prototype as any;

function fakeClient(setupMethod: "srp" | "key") {
    const client = Object.create(proto);
    client.setupMethod = setupMethod;
    client.websocketSessionManager = { closeSession: vi.fn(), connectionProhibitedUntil: new Date(0) };
    client.store = { updateLatestConnectionError: vi.fn() };
    client.showConnectionMessage = vi.fn();
    client.removeStoredKey = vi.fn();
    client.getUsername = () => "user";
    client.getSecurityLevel = () => 2;
    return client;
}

function setupError(code: string, messageParams?: string[]) {
    return { protocol: "setup", error: { code, messageParams } };
}

describe("receiveSetup auth errors", () => {
    it("explains throttling, keeps the key and waits before reconnecting", () => {
        const client = fakeClient("srp");
        const before = Date.now();
        client.receiveSetup(setupError("AUTH_FAILED", [THROTTLED]));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_THROTTLED");
        expect(client.showConnectionMessage).toHaveBeenCalledWith("conn_setup_throttled");
        expect(client.removeStoredKey).not.toHaveBeenCalled();
        expect(client.websocketSessionManager.connectionProhibitedUntil.getTime())
            .toBeGreaterThanOrEqual(before + 42000);
        expect(client.websocketSessionManager.closeSession).toHaveBeenCalled();
    });

    it("reports a wrong pairing password during SRP", () => {
        const client = fakeClient("srp");
        client.receiveSetup(setupError("AUTH_FAILED", ["Keys do not match"]));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_PASSWORD_INCORRECT");
        expect(client.showConnectionMessage.mock.calls[0][0]).toContain("conn_setup_password_incorrect");
    });

    it("discards a stored key that KeePass rejects", () => {
        const client = fakeClient("key");
        client.receiveSetup(setupError("AUTH_FAILED", ["Keys do not match"]));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_STORED_KEY_REJECTED");
        expect(client.showConnectionMessage.mock.calls[0][0]).toContain("conn_setup_stored_key_rejected");
        expect(client.removeStoredKey).toHaveBeenCalledWith("user");
    });

    it("discards a stored key that KeePass does not know", () => {
        const client = fakeClient("key");
        client.receiveSetup(setupError("AUTH_FAILED", [STORED_KEY_NOT_FOUND]));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_STORED_KEY_NOT_FOUND");
        expect(client.showConnectionMessage.mock.calls[0][0]).toContain("conn_setup_stored_key_unknown");
        expect(client.removeStoredKey).toHaveBeenCalled();
    });

    it("keeps the stored key and stays quiet when the challenge got out of step", () => {
        const client = fakeClient("key");
        client.receiveSetup(setupError("AUTH_FAILED", ["Key challenge not started"]));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_CHALLENGE_NOT_STARTED");
        expect(client.showConnectionMessage).not.toHaveBeenCalled();
        expect(client.removeStoredKey).not.toHaveBeenCalled();
    });

    it("keeps the old behaviour for servers that give no reason", () => {
        const client = fakeClient("key");
        client.receiveSetup(setupError("AUTH_FAILED"));
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_FAILED");
        expect(client.showConnectionMessage.mock.calls[0][0]).toContain("conn_setup_failed");
        expect(client.removeStoredKey).toHaveBeenCalled();
    });

    it("reports an unentered pairing password separately from an expired key", () => {
        const srp = fakeClient("srp");
        srp.receiveSetup(setupError("AUTH_EXPIRED"));
        expect(srp.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_PAIRING_EXPIRED");
        expect(srp.showConnectionMessage.mock.calls[0][0]).toContain("conn_setup_pairing_expired");
        expect(srp.removeStoredKey).not.toHaveBeenCalled();

        const key = fakeClient("key");
        key.receiveSetup(setupError("AUTH_EXPIRED"));
        expect(key.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_EXPIRED");
        expect(key.removeStoredKey).toHaveBeenCalled();
    });
});

describe("receive: unauthorised JSON-RPC", () => {
    it("reconnects without discarding the key or showing the unknown error", () => {
        const client = fakeClient("key");
        const sessionManager = { closeSession: vi.fn() };
        client.receive(
            { protocol: "error", error: { code: "AUTH_FAILED", messageParams: ["Not authorised"] } },
            sessionManager
        );
        expect(client.store.updateLatestConnectionError).toHaveBeenCalledWith("AUTH_NOT_AUTHORISED");
        expect(client.showConnectionMessage).not.toHaveBeenCalled();
        expect(client.removeStoredKey).not.toHaveBeenCalled();
        expect(sessionManager.closeSession).toHaveBeenCalled();
    });
});
