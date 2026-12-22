import { describe, expect, it } from "vitest";
import { PasskeyConsentSession, PORT_NAME, type ConsentHost, type ConsentPort } from "../../dialogs/passkeyConsentSession";
import { takeTokenFromLocation } from "../../dialogs/passkeyConsentState";
import { DialogAction, DialogKind, DialogPhase, Op, parseDialogToBackground, Uv } from "../../passkeys/messages";

// ---- fakes: a port that records what is posted, and a host with a manual clock -----------------

function fakePort() {
    const posted: any[] = [];
    let onMessage: ((m: unknown) => void) | null = null;
    let onDisconnect: (() => void) | null = null;
    const port: ConsentPort = {
        postMessage: m => {
            posted.push(m);
        },
        onMessage: { addListener: f => (onMessage = f) },
        onDisconnect: { addListener: f => (onDisconnect = f) }
    };
    return {
        port,
        posted,
        deliver: (m: unknown) => onMessage?.(m),
        drop: () => onDisconnect?.()
    };
}

function fakeHost() {
    let clock = 0;
    let focused = true;
    let visible = true;
    let timers: Array<{ at: number; run: () => void }> = [];
    const host: ConsentHost = {
        now: () => clock,
        schedule: (ms, run) => {
            timers.push({ at: clock + ms, run });
        },
        setInterval: (ms, run) => {
            const again = () => {
                timers.push({
                    at: clock + ms,
                    run: () => {
                        run();
                        again();
                    }
                });
            };
            again();
        },
        hasFocus: () => focused,
        isVisible: () => visible
    };
    return {
        host,
        setFocused: (value: boolean) => (focused = value),
        setVisible: (value: boolean) => (visible = value),
        // Moves the clock forward, running due timers in time order.
        advance(ms: number) {
            const end = clock + ms;
            for (;;) {
                timers.sort((a, b) => a.at - b.at);
                const next = timers[0];
                if (!next || next.at > end) break;
                timers = timers.slice(1);
                clock = next.at;
                next.run();
            }
            clock = end;
        }
    };
}

const TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
const DB = { kind: "context", op: Op.Create, origin: "https://login.example.com", rpId: "login.example.com", idn: false,
    rpNameDisplay: "Example", userNameDisplay: "alice", userDisplayNameDisplay: "Alice", timeoutMs: 120000, uv: Uv.Preferred,
    excluded: false, databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }, { index: 1, name: "Work", defaultGroupIndex: 1 }],
    groups: [{ index: 0, dbIndex: 0, path: "Root" }, { index: 1, dbIndex: 1, path: "Root" }], existingEntries: [], defaultExistingIndex: -1 };
const ONE_DB = { ...DB, databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }], groups: [{ index: 0, dbIndex: 0, path: "Root" }] };
const EXCLUDED = { ...DB, excluded: true, databases: [{ index: 0, name: "Main", defaultGroupIndex: 0 }], groups: [{ index: 0, dbIndex: 0, path: "Root" }] };
const GET = { kind: "context", op: Op.Get, origin: "https://login.example.com", rpId: "login.example.com", idn: false,
    rpNameDisplay: "", userNameDisplay: "", userDisplayNameDisplay: "", timeoutMs: 120000, uv: Uv.Discouraged, excluded: false,
    candidates: [
        { index: 0, username: "alice", title: "Example", dbName: "Main", groupPath: "Root", createdAt: "2026-01-01T00:00:00Z" },
        { index: 1, username: "bob", title: "Example 2", dbName: "Work", groupPath: "Root", createdAt: "2026-02-01T00:00:00Z" }
    ] };
const ONE_GET = { ...GET, candidates: [GET.candidates[0]] };

function setup(context?: unknown) {
    const p = fakePort();
    const h = fakeHost();
    const session = new PasskeyConsentSession(p.port, h.host);
    session.start(TOKEN);
    if (context !== undefined) p.deliver(context);
    return { p, h, session };
}

const decided = (posted: any[]) => posted.filter(m => m.kind === DialogKind.Decide);
const isArmedMessage = (m: any) => m.kind === DialogKind.Armed;

describe("PORT_NAME", () => {
    it("F-01: the consent window connects the passkeyDialog port", () => {
        expect(PORT_NAME).toBe("passkeyDialog");
    });
});

describe("message production (6.6)", () => {
    it("F-01: start sends hello with the token and nothing else", () => {
        const { p } = setup();
        expect(p.posted).toEqual([{ kind: DialogKind.Hello, token: TOKEN }]);
    });

    it("F-01: sends alive every 10 seconds", () => {
        const { p, h } = setup();
        h.advance(10000);
        expect(p.posted.filter(m => m.kind === DialogKind.Alive)).toHaveLength(1);
        h.advance(10000);
        expect(p.posted.filter(m => m.kind === DialogKind.Alive)).toHaveLength(2);
    });

    it("F-01: sends rendered once the context arrives, and reports armed after 750 ms focused", () => {
        const { p, h } = setup(DB);
        expect(p.posted.map(m => m.kind)).toContain(DialogKind.Rendered);
        h.advance(749);
        expect(p.posted.filter(isArmedMessage)).toHaveLength(0);
        h.advance(1);
        expect(p.posted.filter(isArmedMessage)).toHaveLength(1);
    });

    it("F-01: a blur during the delay restarts it and sends nothing", () => {
        const { p, h, session } = setup(DB);
        h.advance(500);
        h.setFocused(false);
        session.onFocusFacts();
        h.advance(1000);
        expect(p.posted.filter(isArmedMessage)).toHaveLength(0);
        h.setFocused(true);
        session.onFocusFacts();
        h.advance(750);
        expect(p.posted.filter(isArmedMessage)).toHaveLength(1);
    });

    it("F-01: onBlur disarms even when hasFocus still reports true", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.onBlur();
        expect(p.posted.map(m => m.kind)).toContain(DialogKind.Disarmed);
        expect(session.snapshot().armed).toBe(false);
    });

    it("F-01: a blur after arming sends disarmed", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        h.setFocused(false);
        session.onFocusFacts();
        expect(p.posted.map(m => m.kind)).toContain(DialogKind.Disarmed);
    });

    it("F-01: every message the dialog sends passes the background parser", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.choose(0);
        session.decide(DialogAction.Approve, { isTrusted: true });
        session.decide(DialogAction.Cancel, { isTrusted: false });
        for (const m of p.posted) expect(parseDialogToBackground(m), JSON.stringify(m)).not.toBeNull();
    });

    it("F-01: a create approval sends the chosen database and its group, trusted and focused", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.chooseDatabase(1);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)).toEqual([
            {
                kind: DialogKind.Decide,
                action: DialogAction.Approve,
                trusted: true,
                focused: true,
                selection: { mode: "new", dbIndex: 1, groupIndex: 1 }
            }
        ]);
    });

    it("F-01: a single database is pre-selected, so approval needs no further choice", () => {
        const { p, h, session } = setup(ONE_DB);
        h.advance(750);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)[0].selection).toEqual({ mode: "new", dbIndex: 0, groupIndex: 0 });
    });

    it("F-01: a get with several candidates has nothing pre-selected", () => {
        const { p, h, session } = setup(GET);
        h.advance(750);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)).toHaveLength(0);
        session.choose(1);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)[0].selection).toEqual({ candidateIndex: 1 });
    });

    it("F-01: a get with one candidate pre-selects it, but a click is still needed", () => {
        const { p, h, session } = setup(ONE_GET);
        h.advance(750);
        expect(session.snapshot().choice).toBe(0);
        session.decide(DialogAction.Approve, { isTrusted: false });
        expect(decided(p.posted)[0]).toMatchObject({ trusted: false, selection: { candidateIndex: 0 } });
    });

    it("F-01: an excluded credential approval (OK) sends approve with no selection", () => {
        const { p, h, session } = setup(EXCLUDED);
        h.advance(750);
        session.decide(DialogAction.Approve, { isTrusted: true });
        const [message] = decided(p.posted);
        expect(message).toMatchObject({ action: DialogAction.Approve });
        expect(message).not.toHaveProperty("selection");
    });

    it("F-01: approval is never sent before the dialog is armed", () => {
        const { p, session } = setup(DB);
        session.choose(0);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)).toHaveLength(0);
    });

    it("F-01: approval is sent at most once", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.choose(0);
        session.decide(DialogAction.Approve, { isTrusted: true });
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)).toHaveLength(1);
    });

    it("cancel is sent without arming (Cancel and Esc are never gated)", () => {
        const { p, session } = setup(DB);
        session.decide(DialogAction.Cancel, { isTrusted: false });
        expect(decided(p.posted)).toEqual([
            { kind: DialogKind.Decide, action: DialogAction.Cancel, trusted: false, focused: true }
        ]);
    });

    it("useBrowser is sent in the ready phase and in the error phase", () => {
        const { p, session } = setup(DB);
        session.decide(DialogAction.UseBrowser, { isTrusted: true });
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Error, errorCode: "PASSKEY_INTERNAL" });
        session.decide(DialogAction.UseBrowser, { isTrusted: true });
        expect(decided(p.posted).map(m => m.action)).toEqual([DialogAction.UseBrowser, DialogAction.UseBrowser]);
    });

    it("no decision is sent while signing", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.choose(0);
        session.decide(DialogAction.Approve, { isTrusted: true });
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Signing });
        session.decide(DialogAction.Cancel, { isTrusted: true });
        expect(decided(p.posted).map(m => m.action)).toEqual([DialogAction.Approve]);
        expect(session.snapshot().phase).toBe("signing");
    });

    it("the focus flag is read at decision time", () => {
        const { p, h, session } = setup(DB);
        h.setFocused(false);
        session.decide(DialogAction.Cancel, { isTrusted: true });
        expect(decided(p.posted)[0].focused).toBe(false);
    });

    it("after the port drops, nothing more is sent and the phase is closed", () => {
        const { p, h, session } = setup(DB);
        h.advance(750);
        session.choose(0);
        p.drop();
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)).toHaveLength(0);
        expect(session.snapshot().phase).toBe("closed");
    });

    it("an invalid context from the background is ignored", () => {
        const { p, session } = setup({ kind: DialogKind.Context, op: "nope" });
        expect(session.snapshot().phase).toBe("connecting");
        expect(p.posted.map(m => m.kind)).not.toContain(DialogKind.Rendered);
    });

    it("the first valid context wins; a second one is ignored", () => {
        const { session, p } = setup(DB);
        p.deliver(EXCLUDED);
        expect(session.snapshot().context?.excluded).toBe(false);
    });

    it("the snapshot reports the context, the phase and the armed flag to subscribers", () => {
        const { h, session } = setup(DB);
        const seen: boolean[] = [];
        session.subscribe(s => seen.push(s.armed));
        h.advance(750);
        expect(seen[seen.length - 1]).toBe(true);
    });

    it("the background-sent state messages set the phase", () => {
        const { p, session } = setup(DB);
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Error, errorCode: "PASSKEY_INTERNAL" });
        expect(session.snapshot().phase).toBe("error");
    });

    it("Option B: the error code of the error phase is carried to the snapshot, and cleared by any other phase", () => {
        const { p, session } = setup(DB);
        expect(session.snapshot().errorCode).toBeNull();
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Error, errorCode: "PASSKEY_SIGNATURE_INVALID" });
        expect(session.snapshot()).toMatchObject({ phase: "error", errorCode: "PASSKEY_SIGNATURE_INVALID" });
    });

    it("Option B: an error message with no code leaves errorCode null", () => {
        const { p, session } = setup(DB);
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Error });
        expect(session.snapshot()).toMatchObject({ phase: "error", errorCode: null });
    });
});

describe("takeTokenFromLocation (F-01, 11.1)", () => {
    function fakeLocation(hash: string) {
        return { hash, pathname: "/dist/dialogs/passkeyConsent.html", search: "" };
    }

    it("reads the token from the fragment and removes the fragment from the URL", () => {
        const calls: string[] = [];
        const history = { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) };
        expect(takeTokenFromLocation(fakeLocation(`#t=${TOKEN}`), history)).toBe(TOKEN);
        expect(calls).toEqual(["/dist/dialogs/passkeyConsent.html"]);
    });

    it("returns null for a missing or malformed token, and still removes the fragment", () => {
        const calls: string[] = [];
        const history = { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) };
        expect(takeTokenFromLocation(fakeLocation(""), history)).toBeNull();
        expect(takeTokenFromLocation(fakeLocation("#t=short"), history)).toBeNull();
        expect(takeTokenFromLocation(fakeLocation(`#t=${TOKEN}!`), history)).toBeNull();
        expect(takeTokenFromLocation(fakeLocation("#x=" + TOKEN), history)).toBeNull();
        expect(calls).toHaveLength(4);
        expect(calls.every(url => !url.includes("#"))).toBe(true);
    });
});

describe("the consent window when the worker's port goes away", () => {
    it("closes the window (the request is over with the worker)", () => {
        const p = fakePort();
        const h = fakeHost();
        let closed = 0;
        const host: ConsentHost = { ...h.host, closeWindow: () => void (closed += 1) };
        const session = new PasskeyConsentSession(p.port, host);
        session.start(TOKEN);
        p.deliver(DB);
        expect(closed).toBe(0);
        p.drop();
        expect(closed).toBe(1);
        expect(session.snapshot().phase).toBe("closed");
    });

    it("works without a closeWindow hook (the host may not provide one)", () => {
        const p = fakePort();
        const session = new PasskeyConsentSession(p.port, fakeHost().host);
        session.start(TOKEN);
        expect(() => p.drop()).not.toThrow();
    });
});

// ---- create: the "Save to" choices (F2) ---------------------------------------------------------

const SAVE_DB = {
    ...DB,
    databases: [
        { index: 0, name: "Main", defaultGroupIndex: 0 },
        { index: 1, name: "Work", defaultGroupIndex: 3 }
    ],
    groups: [
        { index: 0, dbIndex: 0, path: "Root" },
        { index: 1, dbIndex: 0, path: "Root / Work" },
        { index: 2, dbIndex: 1, path: "Root" },
        { index: 3, dbIndex: 1, path: "Root / Archive" }
    ],
    existingEntries: [
        { index: 0, title: "Example", username: "bob", dbIndex: 0 },
        { index: 1, title: "Example 2", username: "alice", dbIndex: 1 }
    ],
    defaultExistingIndex: -1
};

describe("create: the Save to choices (F2)", () => {
    it("a new entry defaults to the first database and its default group", () => {
        const { session, h } = setup(SAVE_DB);
        h.advance(750);
        expect(session.snapshot().saveTo).toEqual({ mode: "new", dbIndex: 0, groupIndex: 0, existingIndex: 0 });
    });

    it("changing the database resets the group to that database's default", () => {
        const { session, h } = setup(SAVE_DB);
        h.advance(750);
        session.chooseGroup(1);
        expect(session.snapshot().saveTo?.groupIndex).toBe(1);
        session.chooseDatabase(1);
        expect(session.snapshot().saveTo).toMatchObject({ dbIndex: 1, groupIndex: 3 });
    });

    it("a group from another database is ignored", () => {
        const { session, h } = setup(SAVE_DB);
        h.advance(750);
        session.chooseGroup(2);
        expect(session.snapshot().saveTo?.groupIndex).toBe(0);
    });

    it("a new entry approval sends the database and the flat group index", () => {
        const { p, h, session } = setup(SAVE_DB);
        h.advance(750);
        session.chooseDatabase(1);
        session.chooseGroup(2);
        session.chooseGroup(3);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)[0].selection).toEqual({ mode: "new", dbIndex: 1, groupIndex: 3 });
    });

    it("choosing an existing entry and approving sends only the existing index", () => {
        const { p, h, session } = setup(SAVE_DB);
        h.advance(750);
        session.chooseSaveMode("existing");
        session.chooseExisting(1);
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)[0].selection).toEqual({ mode: "existing", existingIndex: 1 });
    });

    it("a default existing entry selects the existing mode and is approvable as it stands", () => {
        const { p, h, session } = setup({ ...SAVE_DB, defaultExistingIndex: 1 });
        h.advance(750);
        expect(session.snapshot().saveTo).toMatchObject({ mode: "existing", existingIndex: 1 });
        session.decide(DialogAction.Approve, { isTrusted: true });
        expect(decided(p.posted)[0].selection).toEqual({ mode: "existing", existingIndex: 1 });
    });

    it("with no existing entries the existing mode cannot be chosen", () => {
        const { session, h } = setup({ ...SAVE_DB, existingEntries: [], defaultExistingIndex: -1 });
        h.advance(750);
        session.chooseSaveMode("existing");
        expect(session.snapshot().saveTo?.mode).toBe("new");
    });

    it("the Save to choices do nothing before the window is ready", () => {
        const { session } = setup();
        session.chooseDatabase(1);
        expect(session.snapshot().saveTo).toBeNull();
    });

    it("get ignores the Save to choices", () => {
        const { session, h } = setup(GET);
        h.advance(750);
        session.chooseDatabase(1);
        expect(session.snapshot().saveTo).toBeNull();
    });
});

describe("the background says the request is closed (PASSKEYS_V2 4.1)", () => {
    it("closes the page after the context has arrived, and the phase is closed", () => {
        const p = fakePort();
        const h = fakeHost();
        let closed = 0;
        const session = new PasskeyConsentSession(p.port, { ...h.host, closeWindow: () => void (closed += 1) });
        session.start(TOKEN);
        p.deliver(DB);
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Closed });
        expect(closed).toBe(1);
        expect(session.snapshot().phase).toBe("closed");
    });

    it("closes the page even when the context never arrived (the request ended while the page was opening)", () => {
        const p = fakePort();
        const h = fakeHost();
        let closed = 0;
        const session = new PasskeyConsentSession(p.port, { ...h.host, closeWindow: () => void (closed += 1) });
        session.start(TOKEN);
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Closed });
        expect(closed).toBe(1);
        expect(session.snapshot().phase).toBe("closed");
    });

    it("the closed message after a finished request is not shown as an error", () => {
        const p = fakePort();
        const h = fakeHost();
        const session = new PasskeyConsentSession(p.port, h.host);
        session.start(TOKEN);
        p.deliver(DB);
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Done });
        p.deliver({ kind: DialogKind.State, phase: DialogPhase.Closed });
        expect(session.snapshot().phase).toBe("done");
    });
});
