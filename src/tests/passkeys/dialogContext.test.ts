import { describe, expect, it } from "vitest";
import { dialogContextFor, hasIdnLabel, sanitiseDisplay } from "../../background/passkeys/dialogContext";
import { parseBackgroundToDialog, Op, Uv } from "../../passkeys/messages";
import type { PasskeyRequest } from "../../background/passkeys/PasskeyRequest";
import { PasskeyState } from "../../background/passkeys/PasskeyRequest";

describe("sanitiseDisplay (F-19, 11.2)", () => {
    it("removes bidi embedding, override and isolate controls and C0/C1 controls", () => {
        expect(sanitiseDisplay("pay‮pal.example")).toBe("paypal.example");
        expect(sanitiseDisplay("a⁦b⁩c‎d‏e؜f")).toBe("abcdef");
        expect(sanitiseDisplay("x\u0000y\u001Fz\u007Fw\u009Fq")).toBe("xyzwq");
    });

    it("truncates to 64 characters, counting code points", () => {
        expect(sanitiseDisplay("a".repeat(100))).toHaveLength(64);
        expect(Array.from(sanitiseDisplay("😀".repeat(70)))).toHaveLength(64);
    });

    it("returns an empty string for non-strings", () => {
        expect(sanitiseDisplay(42)).toBe("");
        expect(sanitiseDisplay(undefined)).toBe("");
    });
});

describe("hasIdnLabel (F-19)", () => {
    it("flags any xn-- label, and nothing else", () => {
        expect(hasIdnLabel("xn--mnchen-3ya.de")).toBe(true);
        expect(hasIdnLabel("example.com")).toBe(false);
    });
});

function req(overrides: Partial<PasskeyRequest>): PasskeyRequest {
    return {
        requestId: "r".repeat(22),
        op: Op.Get,
        tabId: 1,
        bridgeConnId: 1,
        callId: 1,
        origin: "https://login.example.com",
        rpId: "login.example.com",
        challengeB64u: "AAAA",
        clientDataJSON: "{}",
        uv: Uv.Preferred,
        userTimeoutMs: 120000,
        createUser: null,
        excludeIds: [],
        allowIds: [],
        excludedHit: false,
        databases: [],
        candidates: [{ index: 0, username: "alice‮", title: "Login", dbName: "Main", groupPath: "Root/Web", createdAt: "2026-01-01T00:00:00Z" }],
        state: PasskeyState.AwaitingUser,
        createdAt: 0,
        expiresAt: 0,
        dialogTokenHash: null,
        dialogWindowId: null,
        dialogPort: null,
        armedAt: null,
        rendered: false,
        lastAlive: 0,
        ...overrides
    };
}

describe("dialogContextFor (6.7)", () => {
    it("a get context lists candidates without UUIDs or credential ids, and passes the schema", () => {
        const ctx = dialogContextFor(req({}));
        expect(JSON.stringify(ctx)).not.toMatch(/entryUuid|credentialId|dbFileName/);
        expect(parseBackgroundToDialog(ctx)).not.toBeNull();
        expect((ctx as any).candidates[0].username).toBe("alice");
    });

    it("a create context lists databases and no existing entries (v1), and passes the schema", () => {
        const ctx = dialogContextFor(
            req({
                op: Op.Create,
                candidates: [],
                databases: [{ index: 0, name: "Main" }],
                createUser: { userId: "AQ", userName: "alice", userDisplayName: "Alice", rpName: "Example", credProps: true }
            })
        );
        expect(ctx).toMatchObject({ kind: "context", op: "create", databases: [{ index: 0, name: "Main" }], existingEntries: [] });
        expect(parseBackgroundToDialog(ctx)).not.toBeNull();
    });
});
