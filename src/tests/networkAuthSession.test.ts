import { describe, expect, it } from "vitest";
import { NetworkAuthSession, type DialogHost, type DialogPort } from "../dialogs/networkAuthSession";
import { NETWORK_AUTH_ALIVE_INTERVAL_MS, parseFromDialog } from "../common/networkAuthMessages";

// ---- fakes: a port that records what is posted, and a host with a manual clock -----------------

function fakePort() {
    const posted: any[] = [];
    let onMessage: ((m: unknown) => void) | null = null;
    let onDisconnect: (() => void) | null = null;
    const port: DialogPort = {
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
    const host: DialogHost = {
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
const ENTRY = (index: number, title: string) => ({
    index,
    title,
    username: "alice",
    dbName: "Main",
    groupPath: "Root",
    iconImageData: ""
});
const CHOOSE = {
    kind: "context",
    mode: "choose",
    entries: [ENTRY(0, "Site"), ENTRY(1, "Site (old)")],
    host: "login.example.com",
    url: "https://login.example.com/private",
    realm: "Members",
    isProxy: false,
    proxyHost: null,
    embedded: false,
    pageHost: null,
    rejected: false,
    requestCount: 1,
    saveTarget: null,
    unlocking: false
};
const LOCKED = { ...CHOOSE, mode: "locked", entries: [] };
const MANUAL = { ...CHOOSE, mode: "manual", entries: [] };

function setup(context?: unknown) {
    const p = fakePort();
    const h = fakeHost();
    const session = new NetworkAuthSession(p.port, h.host);
    session.start(TOKEN);
    if (context !== undefined) p.deliver(context);
    return { p, h, session };
}

const decisions = (posted: any[]) => posted.filter(m => m.kind === "choose" || m.kind === "browserPrompt");

describe("message production", () => {
    it("start sends hello with the token and nothing else", () => {
        const { p } = setup();
        expect(p.posted).toEqual([{ kind: "hello", token: TOKEN }]);
    });

    it("sends alive every NETWORK_AUTH_ALIVE_INTERVAL_MS", () => {
        const { p, h } = setup();
        h.advance(NETWORK_AUTH_ALIVE_INTERVAL_MS);
        expect(p.posted.filter(m => m.kind === "alive")).toHaveLength(1);
        h.advance(NETWORK_AUTH_ALIVE_INTERVAL_MS);
        expect(p.posted.filter(m => m.kind === "alive")).toHaveLength(2);
    });

    it("every message the dialog sends passes the background parser", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.choose(1, { isTrusted: true });
        for (const m of p.posted) expect(parseFromDialog(m), JSON.stringify(m)).not.toBeNull();
    });
});

describe("context handling", () => {
    it("invalid messages from the background are ignored", () => {
        const { session } = setup({ kind: "context", mode: "choose" });
        expect(session.snapshot().phase).toBe("connecting");
        expect(session.snapshot().context).toBeNull();
    });

    it("the first valid context makes the window ready", () => {
        const { session } = setup(CHOOSE);
        expect(session.snapshot().phase).toBe("ready");
        expect(session.snapshot().context?.host).toBe("login.example.com");
    });

    it("a later context replaces the previous one (count update)", () => {
        const { session, p } = setup(CHOOSE);
        p.deliver({ ...CHOOSE, requestCount: 3 });
        expect(session.snapshot().context?.requestCount).toBe(3);
        expect(session.snapshot().phase).toBe("ready");
    });

    it("a later context can change the mode", () => {
        const { session, p } = setup(CHOOSE);
        p.deliver(LOCKED);
        expect(session.snapshot().context?.mode).toBe("locked");
    });

    it("the snapshot is reported to subscribers", () => {
        const { session, h } = setup(CHOOSE);
        const seen: boolean[] = [];
        session.subscribe(s => seen.push(s.canChoose));
        h.advance(750);
        expect(seen[seen.length - 1]).toBe(true);
    });
});

describe("arming", () => {
    it("is armed after 750 ms visible and focused, and not before", () => {
        const { h, session } = setup(CHOOSE);
        h.advance(749);
        expect(session.snapshot().armed).toBe(false);
        h.advance(1);
        expect(session.snapshot().armed).toBe(true);
    });

    it("a blur during the delay restarts it", () => {
        const { h, session } = setup(CHOOSE);
        h.advance(500);
        h.setFocused(false);
        session.onFocusFacts();
        h.advance(1000);
        expect(session.snapshot().armed).toBe(false);
        h.setFocused(true);
        session.onFocusFacts();
        h.advance(750);
        expect(session.snapshot().armed).toBe(true);
    });

    it("onBlur disarms even when hasFocus still reports true", () => {
        const { h, session } = setup(CHOOSE);
        h.advance(750);
        session.onBlur();
        expect(session.snapshot().armed).toBe(false);
        expect(session.snapshot().canChoose).toBe(false);
    });

    it("a hidden window is not armed", () => {
        const { h, session } = setup(CHOOSE);
        h.setVisible(false);
        session.onFocusFacts();
        h.advance(5000);
        expect(session.snapshot().armed).toBe(false);
    });
});

describe("choose", () => {
    it("sends the chosen index, trusted, once armed", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.choose(1, { isTrusted: true });
        expect(decisions(p.posted)).toEqual([{ kind: "choose", index: 1, trusted: true }]);
        expect(session.snapshot().phase).toBe("done");
    });

    it("passes trusted false through when the event is not trusted", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.choose(0, { isTrusted: false });
        expect(decisions(p.posted)).toEqual([{ kind: "choose", index: 0, trusted: false }]);
    });

    it("is refused before the window is armed", () => {
        const { p, session } = setup(CHOOSE);
        session.choose(0, { isTrusted: true });
        expect(decisions(p.posted)).toHaveLength(0);
        expect(session.snapshot().phase).toBe("ready");
    });

    it("is refused when the window has been blurred", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.onBlur();
        session.choose(0, { isTrusted: true });
        expect(decisions(p.posted)).toHaveLength(0);
    });

    it("is refused for an index that is not in the context", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.choose(7, { isTrusted: true });
        session.choose(-1, { isTrusted: true });
        expect(decisions(p.posted)).toHaveLength(0);
        expect(session.snapshot().phase).toBe("ready");
    });

    it("is refused in locked and manual modes", () => {
        for (const context of [LOCKED, MANUAL]) {
            const { p, h, session } = setup(context);
            h.advance(750);
            session.choose(0, { isTrusted: true });
            expect(decisions(p.posted)).toHaveLength(0);
        }
    });

    it("is refused before any context arrives", () => {
        const { p, h, session } = setup();
        h.advance(750);
        session.choose(0, { isTrusted: true });
        expect(decisions(p.posted)).toHaveLength(0);
    });

    it("only one decision is sent", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        session.choose(0, { isTrusted: true });
        session.choose(1, { isTrusted: true });
        session.useBrowserPrompt();
        expect(decisions(p.posted)).toHaveLength(1);
    });
});

describe("useBrowserPrompt", () => {
    it("works without arming", () => {
        const { p, session } = setup(CHOOSE);
        session.useBrowserPrompt();
        expect(decisions(p.posted)).toEqual([{ kind: "browserPrompt" }]);
        expect(session.snapshot().phase).toBe("done");
    });

    it("is not sent before a context is ready", () => {
        const { p, session } = setup();
        session.useBrowserPrompt();
        expect(decisions(p.posted)).toHaveLength(0);
    });
});

describe("disconnect", () => {
    it("moves to closed and sends nothing more", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        p.drop();
        expect(session.snapshot().phase).toBe("closed");
        session.choose(0, { isTrusted: true });
        expect(decisions(p.posted)).toHaveLength(0);
    });

    it("after a decision the phase stays done", () => {
        const { p, session } = setup(CHOOSE);
        session.useBrowserPrompt();
        p.drop();
        expect(session.snapshot().phase).toBe("done");
    });

    it("tolerates a port whose postMessage throws", () => {
        const port: DialogPort = {
            postMessage: () => {
                throw new Error("gone");
            },
            onMessage: { addListener: () => undefined },
            onDisconnect: { addListener: () => undefined }
        };
        const h = fakeHost();
        const session = new NetworkAuthSession(port, h.host);
        expect(() => session.start(TOKEN)).not.toThrow();
        expect(() => h.advance(NETWORK_AUTH_ALIVE_INTERVAL_MS)).not.toThrow();
    });
});

describe("unlock (locked mode)", () => {
    it("sends unlock with the trusted flag once armed", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        expect(session.snapshot().canUnlock).toBe(true);
        session.requestUnlock({ isTrusted: true });
        expect(p.posted.filter(m => m.kind === "unlock")).toEqual([{ kind: "unlock", trusted: true }]);
        expect(session.snapshot().phase).toBe("ready");
    });

    it("passes trusted false through", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        session.requestUnlock({ isTrusted: false });
        expect(p.posted.filter(m => m.kind === "unlock")).toEqual([{ kind: "unlock", trusted: false }]);
    });

    it("is refused before arming, and when blurred", () => {
        const { p, h, session } = setup(LOCKED);
        expect(session.snapshot().canUnlock).toBe(false);
        session.requestUnlock({ isTrusted: true });
        h.advance(750);
        session.onBlur();
        session.requestUnlock({ isTrusted: true });
        expect(p.posted.filter(m => m.kind === "unlock")).toHaveLength(0);
    });

    it("is refused in choose and manual modes", () => {
        for (const context of [CHOOSE, MANUAL]) {
            const { p, h, session } = setup(context);
            h.advance(750);
            expect(session.snapshot().canUnlock).toBe(false);
            session.requestUnlock({ isTrusted: true });
            expect(p.posted.filter(m => m.kind === "unlock")).toHaveLength(0);
        }
    });

    it("is refused while the background reports that it is unlocking", () => {
        const { p, h, session } = setup({ ...LOCKED, unlocking: true });
        h.advance(750);
        expect(session.snapshot().canUnlock).toBe(false);
        session.requestUnlock({ isTrusted: true });
        expect(p.posted.filter(m => m.kind === "unlock")).toHaveLength(0);
    });

    it("is sent only once per context", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        session.requestUnlock({ isTrusted: true });
        session.requestUnlock({ isTrusted: true });
        expect(p.posted.filter(m => m.kind === "unlock")).toHaveLength(1);
        expect(session.snapshot().canUnlock).toBe(false);
    });

    it("can be asked again after a new context arrives", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        session.requestUnlock({ isTrusted: true });
        p.deliver({ ...LOCKED, unlocking: false });
        expect(session.snapshot().canUnlock).toBe(true);
        session.requestUnlock({ isTrusted: true });
        expect(p.posted.filter(m => m.kind === "unlock")).toHaveLength(2);
    });

    it("every unlock message passes the background parser", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        session.requestUnlock({ isTrusted: true });
        for (const m of p.posted.filter(x => x.kind === "unlock")) expect(parseFromDialog(m)).not.toBeNull();
    });
});

describe("manual login (manual and choose modes)", () => {
    it("sends the typed login as the single manual message, trusted", () => {
        const { p, h, session } = setup({ ...MANUAL, saveTarget: "Main" });
        h.advance(750);
        expect(session.submitManual("alice", "s3cret", true, { isTrusted: true })).toBe(true);
        expect(p.posted.filter(m => m.kind === "manual")).toEqual([
            { kind: "manual", username: "alice", password: "s3cret", save: true, trusted: true }
        ]);
        expect(session.snapshot().phase).toBe("done");
    });

    it("save is false when there is no save target, even if asked", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        session.submitManual("alice", "pw", true, { isTrusted: true });
        expect(p.posted.find(m => m.kind === "manual").save).toBe(false);
    });

    it("save is false when the user did not ask to save", () => {
        const { p, h, session } = setup({ ...CHOOSE, saveTarget: "Main" });
        h.advance(750);
        session.submitManual("alice", "pw", false, { isTrusted: true });
        expect(p.posted.find(m => m.kind === "manual").save).toBe(false);
    });

    it("is available in choose mode as well as manual mode", () => {
        const { p, h, session } = setup(CHOOSE);
        h.advance(750);
        expect(session.snapshot().canSubmitManual).toBe(true);
        session.submitManual("alice", "pw", false, { isTrusted: false });
        expect(p.posted.find(m => m.kind === "manual")).toEqual({
            kind: "manual",
            username: "alice",
            password: "pw",
            save: false,
            trusted: false
        });
    });

    it("is refused before arming, and when blurred", () => {
        const { p, h, session } = setup(MANUAL);
        expect(session.submitManual("alice", "pw", false, { isTrusted: true })).toBe(false);
        h.advance(750);
        session.onBlur();
        expect(session.submitManual("alice", "pw", false, { isTrusted: true })).toBe(false);
        expect(p.posted.filter(m => m.kind === "manual")).toHaveLength(0);
    });

    it("is refused in locked mode", () => {
        const { p, h, session } = setup(LOCKED);
        h.advance(750);
        expect(session.snapshot().canSubmitManual).toBe(false);
        expect(session.submitManual("alice", "pw", false, { isTrusted: true })).toBe(false);
        expect(p.posted.filter(m => m.kind === "manual")).toHaveLength(0);
    });

    it("is refused when both fields are empty", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        expect(session.submitManual("", "", false, { isTrusted: true })).toBe(false);
        expect(p.posted.filter(m => m.kind === "manual")).toHaveLength(0);
        expect(session.snapshot().phase).toBe("ready");
    });

    it("an empty username with a password is allowed", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        expect(session.submitManual("", "pw", false, { isTrusted: true })).toBe(true);
        expect(parseFromDialog(p.posted.find(m => m.kind === "manual"))).not.toBeNull();
    });

    it("refuses a value longer than the protocol allows, without sending", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        expect(session.submitManual("alice", "x".repeat(4097), false, { isTrusted: true })).toBe(false);
        expect(p.posted.filter(m => m.kind === "manual")).toHaveLength(0);
    });

    it("only one decision is sent", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        session.submitManual("alice", "pw", false, { isTrusted: true });
        expect(session.submitManual("alice", "pw", false, { isTrusted: true })).toBe(false);
        session.useBrowserPrompt();
        expect(decisions(p.posted)).toHaveLength(0);
        expect(p.posted.filter(m => m.kind === "manual")).toHaveLength(1);
    });

    it("the password is not kept: it is absent from the snapshot and later messages", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        session.submitManual("alice", "hunter2-unique", false, { isTrusted: true });
        expect(JSON.stringify(session.snapshot())).not.toContain("hunter2-unique");
        p.deliver({ ...MANUAL, requestCount: 2 });
        expect(JSON.stringify(session.snapshot())).not.toContain("hunter2-unique");
    });

    it("never sends the password in any message other than the manual one", () => {
        const { p, h, session } = setup(MANUAL);
        h.advance(750);
        session.submitManual("alice", "hunter2-unique", false, { isTrusted: true });
        for (const m of p.posted.filter(x => x.kind !== "manual")) {
            expect(JSON.stringify(m)).not.toContain("hunter2-unique");
        }
    });
});

describe("snapshot flags", () => {
    it("are both false before any context", () => {
        const { session } = setup();
        expect(session.snapshot()).toMatchObject({ canUnlock: false, canSubmitManual: false });
    });

    it("are false while blurred in every mode", () => {
        for (const context of [CHOOSE, LOCKED, MANUAL]) {
            const { h, session } = setup(context);
            h.advance(750);
            session.onBlur();
            expect(session.snapshot()).toMatchObject({ canUnlock: false, canSubmitManual: false, canChoose: false });
        }
    });
});
