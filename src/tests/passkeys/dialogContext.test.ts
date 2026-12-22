import { describe, expect, it } from "vitest";
import { buildCreateView, dialogContextFor, hasIdnLabel } from "../../background/passkeys/dialogContext";
import { parseBackgroundToDialog, Op, Uv } from "../../passkeys/messages";
import type { PasskeyRequest } from "../../background/passkeys/PasskeyRequest";
import { PasskeyState } from "../../background/passkeys/PasskeyRequest";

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
        surface: null,
        dialogWindowId: null,
        overrideTabId: null,
        dialogPort: null,
        conditional: false,
        clickFrameId: null,
        passwordsAvailable: false,
        offerShown: false,
        upgrade: false,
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

    it("F2: a create context carries the view's databases, groups and existing entries, and passes the schema", () => {
        const view = buildCreateView({
            databases: [{ dbFileName: "/db/a.kdbx", name: "Main", groups: [{ uuid: "g1", path: "Root" }] }],
            existing: [],
            userName: "alice",
            mruGroupFor: () => undefined
        });
        const ctx = dialogContextFor(
            req({
                op: Op.Create,
                candidates: [],
                createUser: { userId: "AQ", userName: "alice", userDisplayName: "Alice", rpName: "Example", credProps: true }
            }),
            view
        );
        expect(ctx).toMatchObject({
            kind: "context",
            op: "create",
            databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }],
            groups: [{ index: 0, dbIndex: 0, path: "Root" }],
            existingEntries: [],
            defaultExistingIndex: -1
        });
        expect(parseBackgroundToDialog(ctx)).not.toBeNull();
    });
});
