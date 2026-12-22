// Pure pieces of conditional sign-in (F3, part B): the bridge call table, the message formats, the consent context and
// session, and the one message the page may receive about an offer.
import { describe, expect, it } from "vitest";
import { createCallTable } from "../../passkeys/bridge/callState";
import { DialogAction, DialogKind, DialogPhase, Op, parseBackgroundToDialog, parseBackgroundToIsolated, parseDialogToBackground } from "../../passkeys/messages";
import { dialogContextFor } from "../../background/passkeys/dialogContext";
import { PasskeyState, type PasskeyRequest } from "../../background/passkeys/PasskeyRequest";
import { Uv } from "../../passkeys/messages";
import { pageOfferMessage, sendPageOffer } from "../../background/passkeys/pageOffer";
import { Action } from "../../common/Action";
import { PasskeyConsentSession, PORT_NAME, type ConsentHost, type ConsentPort } from "../../dialogs/passkeyConsentSession";

describe("F3: the bridge call table", () => {
    it("a conditional call has no deadline: claim is accepted long after, and the deadline never fires", () => {
        const t = createCallTable();
        expect(t.begin(1, 0, 2800, true)).toBe(true);
        expect(t.onDeadline(1)).toBe(false);
        expect(t.claim(1, 10_000_000)).toBe("claimed");
    });

    it("a modal call keeps its deadline", () => {
        const t = createCallTable();
        t.begin(2, 0, 2800, false);
        expect(t.onDeadline(2)).toBe(true);
    });

    it("bgPending is true only for a live conditional call", () => {
        const t = createCallTable();
        t.begin(1, 0, 2800, true);
        t.begin(2, 0, 2800, false);
        expect(t.bgPending(1)).toBe(true);
        expect(t.bgPending(2)).toBe(false);
        expect(t.bgPending(3)).toBe(false);
        t.bgFallthrough(1);
        expect(t.bgPending(1)).toBe(false);
    });
});

describe("F3: messages", () => {
    it("the background may send pending to the bridge for a call", () => {
        expect(parseBackgroundToIsolated({ kind: "decision", callId: 3, d: "pending" })).toEqual({ kind: "decision", callId: 3, d: "pending" });
    });

    it("the show-passwords decision is accepted from the consent page, and an unknown decision is not", () => {
        expect(parseDialogToBackground({ kind: DialogKind.Decide, action: DialogAction.ShowPasswords, trusted: true, focused: true })).not.toBeNull();
        expect(parseDialogToBackground({ kind: DialogKind.Decide, action: "showEverything", trusted: true, focused: true })).toBeNull();
    });

    it("a get context may say it is conditional and whether passwords are available", () => {
        const parsed = parseBackgroundToDialog({
            kind: DialogKind.Context,
            op: Op.Get,
            origin: "https://login.example.com",
            rpId: "login.example.com",
            idn: false,
            rpNameDisplay: "",
            userNameDisplay: "",
            userDisplayNameDisplay: "",
            timeoutMs: 120000,
            uv: Uv.Preferred,
            excluded: false,
            conditional: true,
            passwordsAvailable: true,
            candidates: []
        });
        expect(parsed).toMatchObject({ conditional: true, passwordsAvailable: true });
    });
});

function requestFor(overrides: Partial<PasskeyRequest>): PasskeyRequest {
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
        candidates: [{ index: 0, username: "alice", title: "Login", dbName: "Main", groupPath: "Root", createdAt: "" }],
        state: PasskeyState.AwaitingUser,
        createdAt: 0,
        expiresAt: 0,
        dialogTokenHash: null,
        surface: null,
        dialogWindowId: null,
        overrideTabId: null,
        dialogPort: null,
        armedAt: null,
        rendered: false,
        lastAlive: 0,
        conditional: false,
        clickFrameId: null,
        passwordsAvailable: false,
        offerShown: false,
        upgrade: false,
        ...overrides
    };
}

describe("F3: the consent context of a conditional request", () => {
    it("a conditional get context carries the two booleans and the candidates", () => {
        const ctx = dialogContextFor(requestFor({ conditional: true, passwordsAvailable: true }));
        expect(ctx).toMatchObject({ kind: DialogKind.Context, conditional: true, passwordsAvailable: true });
        expect((ctx as { candidates: unknown[] }).candidates).toHaveLength(1);
    });

    it("a modal get context has the same shape as before (no conditional members)", () => {
        const ctx = dialogContextFor(requestFor({}));
        expect(ctx).not.toHaveProperty("conditional");
        expect(ctx).not.toHaveProperty("passwordsAvailable");
    });
});

// A consent session with a port and host that the test drives.
function session() {
    const posted: unknown[] = [];
    let onMessage: (m: unknown) => void = () => undefined;
    const port: ConsentPort = {
        postMessage: m => void posted.push(m),
        onMessage: { addListener: f => (onMessage = f) },
        onDisconnect: { addListener: () => undefined }
    };
    const host: ConsentHost = {
        now: () => 0,
        schedule: () => undefined,
        setInterval: () => undefined,
        hasFocus: () => true,
        isVisible: () => true
    };
    const s = new PasskeyConsentSession(port, host);
    s.start("AAAAAAAAAAAAAAAAAAAAAA");
    const context = (extra: Record<string, unknown>) =>
        onMessage({
            kind: DialogKind.Context,
            op: Op.Get,
            origin: "https://login.example.com",
            rpId: "login.example.com",
            idn: false,
            rpNameDisplay: "",
            userNameDisplay: "",
            userDisplayNameDisplay: "",
            timeoutMs: 120000,
            uv: Uv.Preferred,
            excluded: false,
            candidates: [{ index: 0, username: "a", title: "t", dbName: "d", groupPath: "g", createdAt: "" }],
            ...extra
        });
    return { s, posted, context, deliver: (m: unknown) => onMessage(m) };
}

describe("F3: the Show passwords button in the consent session", () => {
    it("is allowed only for a conditional request whose frame has password matches", () => {
        const withMatches = session();
        withMatches.context({ conditional: true, passwordsAvailable: true });
        withMatches.s.decide(DialogAction.ShowPasswords, { isTrusted: true });
        expect(withMatches.posted.filter(m => (m as { action?: string }).action === DialogAction.ShowPasswords)).toHaveLength(1);

        const withoutMatches = session();
        withoutMatches.context({ conditional: true, passwordsAvailable: false });
        withoutMatches.s.decide(DialogAction.ShowPasswords, { isTrusted: true });
        expect(withoutMatches.posted.filter(m => (m as { action?: string }).action === DialogAction.ShowPasswords)).toHaveLength(0);

        const modal = session();
        modal.context({});
        modal.s.decide(DialogAction.ShowPasswords, { isTrusted: true });
        expect(modal.posted.filter(m => (m as { action?: string }).action === DialogAction.ShowPasswords)).toHaveLength(0);
    });

    it("a closed page sends nothing more", () => {
        const v = session();
        v.context({ conditional: true, passwordsAvailable: true });
        v.deliver({ kind: DialogKind.State, phase: DialogPhase.Closed });
        v.s.decide(DialogAction.ShowPasswords, { isTrusted: true });
        expect(v.posted.filter(m => (m as { action?: string }).action === DialogAction.ShowPasswords)).toHaveLength(0);
        expect(PORT_NAME).toBe("passkeyDialog");
    });
});

describe("F3: the one message the page may receive about an offer", () => {
    it("is the action and a single boolean, and nothing else", () => {
        expect(pageOfferMessage(true)).toEqual({ action: Action.PasskeyOffer, passkeyOffer: { available: true } });
        expect(pageOfferMessage(false)).toEqual({ action: Action.PasskeyOffer, passkeyOffer: { available: false } });
        expect(Object.keys(pageOfferMessage(true)).sort()).toEqual(["action", "passkeyOffer"]);
    });

    it("goes to the top frame's port only, and a missing top frame gets nothing", () => {
        const top: unknown[] = [];
        sendPageOffer({ postMessage: m => void top.push(m) }, true);
        expect(top).toEqual([{ action: Action.PasskeyOffer, passkeyOffer: { available: true } }]);
        expect(() => sendPageOffer(undefined, true)).not.toThrow();
    });

    it("a page port that has gone away does not throw", () => {
        expect(() =>
            sendPageOffer(
                {
                    postMessage: () => {
                        throw new Error("gone");
                    }
                },
                false
            )
        ).not.toThrow();
    });
});
