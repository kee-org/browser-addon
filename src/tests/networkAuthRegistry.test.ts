import { describe, expect, it, vi } from "vitest";
import {
    DIALOG_HEIGHT,
    DIALOG_WIDTH,
    NetworkAuthDialogs,
    type DialogHooks,
    type DialogOutcome,
    type DialogRequest,
    type DialogWindowApi,
    type PortLike
} from "../background/networkAuthDialogs";
import { buildContext, type ChallengeDetails, type WindowBounds } from "../background/networkAuthContext";
import { NETWORK_AUTH_MIN_DECISION_MS, type NetworkAuthDialogMode, type NetworkAuthEntryView } from "../common/networkAuthMessages";

const RUNTIME = "ext-id";
const PAGE = "chrome-extension://ext-id/dist/dialogs/NetworkAuth.html";
const BROWSER_PROMPT: DialogOutcome = { kind: "browserPrompt" };

const views: NetworkAuthEntryView[] = [
    { index: 0, title: "Alice entry", username: "alice", dbName: "db", groupPath: "g", iconImageData: "" },
    { index: 1, title: "Bob entry", username: "bob", dbName: "db", groupPath: "g", iconImageData: "" }
];

const challenge: ChallengeDetails = { requestId: 0, url: "https://site.example/login", realm: "Site", frameId: 0, type: "main_frame" };

function request(requestId: string, key = "k", tabId: number | undefined = 1, mode: NetworkAuthDialogMode = "choose"): DialogRequest {
    return {
        requestId,
        key,
        tabId,
        context: buildContext(challenge, mode, views, false),
        credentials: [
            { username: "alice", password: "pw-alice" },
            { username: "bob", password: "pw-bob" }
        ]
    };
}

// ---- fakes --------------------------------------------------------------------------------------

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// A 22 character base64url token, distinct for each n
const tokenN = (n: number) => "A".repeat(20) + String(n).padStart(2, "0");

function fakeWindows(options: { hold?: boolean; fail?: boolean; bounds?: WindowBounds | null; boundsReject?: boolean } = {}) {
    let nextId = 100;
    const creates: { id: number; url: string; size: Record<string, number | undefined>; settle(ok: boolean): void }[] = [];
    const removed: number[] = [];
    const api: DialogWindowApi = {
        create: vi.fn(
            (url: string, size) =>
                new Promise<number>((resolve, reject) => {
                    const id = nextId++;
                    const entry = {
                        id,
                        url,
                        size,
                        settle: (ok: boolean) => (ok ? resolve(id) : reject(new Error("no window")))
                    };
                    creates.push(entry);
                    if (!options.hold) entry.settle(!options.fail);
                })
        ),
        remove: vi.fn(async (id: number) => {
            removed.push(id);
        }),
        parentBounds: vi.fn(async () => {
            if (options.boundsReject) throw new Error("no parent");
            return options.bounds === undefined ? null : options.bounds;
        })
    };
    return { api, creates, removed };
}

function fakePort(sender: PortLike["sender"]) {
    const posted: unknown[] = [];
    let onMessage: ((m: unknown) => void) | null = null;
    let onDisconnect: (() => void) | null = null;
    const port: PortLike = {
        sender,
        postMessage: m => {
            posted.push(m);
        },
        disconnect: vi.fn(),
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

const senderFor = (windowId: number, token: string, overrides: Record<string, unknown> = {}) => ({
    id: RUNTIME,
    url: PAGE + "#t=" + token,
    frameId: 0,
    tab: { windowId },
    ...overrides
});

function harness(
    windowOptions: Parameters<typeof fakeWindows>[0] = {},
    hooks?: DialogHooks
) {
    const windows = fakeWindows(windowOptions);
    let clock = 10000;
    let counter = 0;
    const registry = new NetworkAuthDialogs(
        {
            windows: windows.api,
            runtimeId: RUNTIME,
            pageUrl: PAGE,
            newToken: () => tokenN(++counter),
            now: () => clock
        },
        hooks
    );
    return {
        registry,
        windows,
        advance: (ms: number) => {
            clock += ms;
        }
    };
}

// The token in the window URL, which only the background and that window know
const tokenOf = (createEntry: { url: string }) => createEntry.url.split("#t=")[1];

// Opens a dialog for a request and binds a port to it with a valid hello. Returns what the test needs.
async function openAndBind(h: ReturnType<typeof harness>, requestId: string, key = "k", tabId: number | undefined = 1) {
    const outcome = h.registry.present(request(requestId, key, tabId));
    await flush();
    const win = h.windows.creates[h.windows.creates.length - 1];
    const token = tokenOf(win);
    const page = fakePort(senderFor(win.id, token));
    h.registry.onPort(page.port);
    page.deliver({ kind: "hello", token });
    await flush();
    return { outcome, win, token, page };
}

// The outcome of a promise, or "pending" when it has not settled yet
function track(p: Promise<DialogOutcome>) {
    const state: { value: DialogOutcome | "pending" } = { value: "pending" };
    p.then(v => {
        state.value = v;
    });
    return state;
}

// ---- open and join -----------------------------------------------------------------------------

describe("NetworkAuthDialogs: opening windows", () => {
    it("opens one window per key with the token in the fragment and the dialog size", async () => {
        const h = harness();
        h.registry.present(request("r1", "k1"));
        h.registry.present(request("r2", "k2"));
        await flush();

        expect(h.windows.creates).toHaveLength(2);
        const [a, b] = h.windows.creates;
        expect(a.url).toMatch(new RegExp("^" + PAGE + "#t=[A-Za-z0-9_-]{22}$"));
        expect(tokenOf(a)).not.toBe(tokenOf(b));
        expect(a.size).toMatchObject({ width: DIALOG_WIDTH, height: DIALOG_HEIGHT });
        expect(h.registry.pendingCount()).toBe(2);
    });

    it("centres the window over the parent window when its bounds are known", async () => {
        const h = harness({ bounds: { left: 100, top: 50, width: 1000, height: 800 } });
        h.registry.present(request("r1"));
        await flush();
        expect(h.windows.creates[0].size).toMatchObject({ width: DIALOG_WIDTH, height: DIALOG_HEIGHT, left: 360, top: 170 });
    });

    it("opens without a position when the parent bounds reject", async () => {
        const h = harness({ boundsReject: true });
        h.registry.present(request("r1"));
        await flush();
        expect(h.windows.creates).toHaveLength(1);
        expect(h.windows.creates[0].size.left).toBeUndefined();
        expect(h.windows.creates[0].size.top).toBeUndefined();
    });

    it("settles with browserPrompt when the window cannot be created", async () => {
        const h = harness({ fail: true });
        const outcome = track(h.registry.present(request("r1")));
        await flush();
        expect(outcome.value).toEqual(BROWSER_PROMPT);
        expect(h.registry.pendingCount()).toBe(0);
    });

    it("joins an open dialog for the same key without opening a second window", async () => {
        const h = harness();
        const { win, page } = await openAndBind(h, "r1", "same");
        const second = track(h.registry.present(request("r2", "same")));
        await flush();

        expect(h.windows.creates).toHaveLength(1);
        expect(h.registry.pendingCount()).toBe(1);
        const last = page.posted[page.posted.length - 1] as { requestCount: number };
        expect(last.requestCount).toBe(2);
        expect(second.value).toBe("pending");
        expect(win.id).toBeDefined();
    });

    it("keeps a dialog for a different key separate", async () => {
        const h = harness();
        await openAndBind(h, "r1", "one");
        h.registry.present(request("r2", "two"));
        await flush();
        expect(h.windows.creates).toHaveLength(2);
    });
});

// ---- binding -----------------------------------------------------------------------------------

describe("NetworkAuthDialogs: binding a port", () => {
    it("binds a hello that arrives before the window is created, once creation resolves", async () => {
        const h = harness({ hold: true });
        h.registry.present(request("r1"));
        await flush();
        const win = h.windows.creates[0];
        const token = tokenOf(win);
        const page = fakePort(senderFor(win.id, token));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token });
        await flush();
        expect(page.posted).toHaveLength(0);

        win.settle(true);
        await flush();
        expect(page.posted).toHaveLength(1);
        expect(page.posted[0]).toMatchObject({ kind: "context", requestCount: 1 });
    });

    it("sends the context only after a valid hello and never before", async () => {
        const h = harness();
        h.registry.present(request("r1"));
        await flush();
        const win = h.windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        await flush();
        expect(page.posted).toHaveLength(0);
    });

    it("ignores a hello with the wrong token", async () => {
        const h = harness();
        h.registry.present(request("r1"));
        await flush();
        const win = h.windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenN(99)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenN(99) });
        await flush();
        expect(page.posted).toHaveLength(0);
    });

    it("ignores a hello from a sender that is not the dialog window", async () => {
        const h = harness();
        h.registry.present(request("r1"));
        await flush();
        const win = h.windows.creates[0];
        const token = tokenOf(win);
        const cases: Record<string, unknown>[] = [
            { tab: { windowId: win.id + 50 } }, // another window
            { id: "someone-else" }, // another extension
            { frameId: 3 }, // a sub-frame of the window
            { url: "chrome-extension://ext-id/dist/dialogs/other.html#t=" + token }, // another page
            { url: "https://evil.example/" + "#t=" + token }, // a web page
            { url: undefined },
            { tab: undefined }
        ];
        for (const overrides of cases) {
            const page = fakePort({ ...senderFor(win.id, token), ...overrides } as any);
            h.registry.onPort(page.port);
            page.deliver({ kind: "hello", token });
            await flush();
            expect(page.posted).toHaveLength(0);
        }
        // The real window still binds afterwards
        const real = fakePort(senderFor(win.id, token));
        h.registry.onPort(real.port);
        real.deliver({ kind: "hello", token });
        await flush();
        expect(real.posted).toHaveLength(1);
    });

    it("binds a dialog to one port only", async () => {
        const h = harness();
        const { win, token, page } = await openAndBind(h, "r1");
        const intruder = fakePort(senderFor(win.id, token));
        h.registry.onPort(intruder.port);
        intruder.deliver({ kind: "hello", token });
        await flush();
        expect(intruder.posted).toHaveLength(0);
        expect(page.posted).toHaveLength(1);
    });

    it("never sends credentials to a port", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        await outcome;
        const everything = JSON.stringify(page.posted);
        expect(everything).not.toMatch(/pw-alice|pw-bob|password/);
        expect(page.posted.length).toBeGreaterThan(0);
    });

    it("ignores messages from a port that never bound, and unparseable messages from the bound port", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        const before = page.posted.length;
        const stranger = fakePort(undefined);
        h.registry.onPort(stranger.port);
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        stranger.deliver({ kind: "choose", index: 0, trusted: true });
        page.deliver("choose");
        page.deliver({ kind: "choose", index: 0, trusted: true, extra: 1 });
        page.deliver({ kind: "choose", index: "0", trusted: true });
        page.deliver({ kind: "hello", token: "short" });
        page.deliver(null);
        await flush();
        expect(track(outcome).value).toBe("pending");
        expect(page.posted.length).toBe(before);
    });
});

// ---- decisions ----------------------------------------------------------------------------------

describe("NetworkAuthDialogs: decisions", () => {
    it("a trusted choose after the delay resolves every request of the dialog with that entry", async () => {
        const h = harness();
        const { outcome: first, page } = await openAndBind(h, "r1", "same");
        const second = h.registry.present(request("r2", "same"));
        await flush();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "choose", index: 1, trusted: true });
        await flush();

        const expected = { kind: "credentials", credentials: { username: "bob", password: "pw-bob" }, entryIndex: 1 };
        expect(await first).toEqual(expected);
        expect(await second).toEqual(expected);
    });

    it("refuses an untrusted choose", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS * 10);
        page.deliver({ kind: "choose", index: 0, trusted: false });
        await flush();
        expect(track(outcome).value).toBe("pending");
    });

    it("refuses a choose that comes sooner than the minimum delay, and accepts it exactly at the delay", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS - 1);
        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(track(outcome).value).toBe("pending");

        h.advance(1);
        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(await outcome).toEqual({ kind: "credentials", credentials: { username: "alice", password: "pw-alice" }, entryIndex: 0 });
    });

    it("refuses an index that has no credentials", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        for (const index of [2, 99]) {
            page.deliver({ kind: "choose", index, trusted: true });
        }
        await flush();
        expect(track(outcome).value).toBe("pending");
        page.deliver({ kind: "choose", index: 1, trusted: true });
        await flush();
        expect(await outcome).toMatchObject({ kind: "credentials", entryIndex: 1 });
    });

    it("refuses a choose when the dialog is not in choose mode", async () => {
        const h = harness();
        const outcome = h.registry.present(request("r1", "k", 1, "manual"));
        await flush();
        const win = h.windows.creates[0];
        const token = tokenOf(win);
        const page = fakePort(senderFor(win.id, token));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token });
        await flush();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(track(outcome).value).toBe("pending");
    });

    it("settles once: a second choose, or a later browserPrompt, does nothing", async () => {
        const h = harness();
        const { outcome, page, win } = await openAndBind(h, "r1");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "choose", index: 0, trusted: true });
        page.deliver({ kind: "choose", index: 1, trusted: true });
        page.deliver({ kind: "browserPrompt" });
        await flush();
        expect(await outcome).toEqual({ kind: "credentials", credentials: { username: "alice", password: "pw-alice" }, entryIndex: 0 });
        expect(h.windows.removed).toEqual([win.id]);
        expect(h.registry.pendingCount()).toBe(0);
    });

    it("browserPrompt resolves every request at once, without any delay", async () => {
        const h = harness();
        const { outcome, page, win } = await openAndBind(h, "r1", "same");
        const other = h.registry.present(request("r2", "same"));
        await flush();
        page.deliver({ kind: "browserPrompt" });
        await flush();
        expect(await outcome).toEqual(BROWSER_PROMPT);
        expect(await other).toEqual(BROWSER_PROMPT);
        expect(h.windows.removed).toEqual([win.id]);
    });

    it("a port disconnect resolves every request with browserPrompt", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        page.drop();
        await flush();
        expect(await outcome).toEqual(BROWSER_PROMPT);
        expect(h.registry.pendingCount()).toBe(0);
    });

    it("a disconnect of a port that never bound does not settle the dialog", async () => {
        const h = harness();
        const outcome = track(h.registry.present(request("r1")));
        await flush();
        const stranger = fakePort(undefined);
        h.registry.onPort(stranger.port);
        stranger.drop();
        await flush();
        expect(outcome.value).toBe("pending");
        expect(h.registry.pendingCount()).toBe(1);
    });

    it("closing the dialog's window resolves every request with browserPrompt, and other windows are unaffected", async () => {
        const h = harness();
        const first = await openAndBind(h, "r1", "one");
        const second = track(h.registry.present(request("r2", "two")));
        await flush();

        h.registry.onWindowRemoved(first.win.id + 1000);
        expect(h.registry.pendingCount()).toBe(2);
        expect(second.value).toBe("pending");

        h.registry.onWindowRemoved(first.win.id);
        expect(await first.outcome).toEqual(BROWSER_PROMPT);
        expect(h.registry.pendingCount()).toBe(1);
    });

    it("closing the originating tab resolves that dialog with browserPrompt", async () => {
        const h = harness();
        const mine = track(h.registry.present(request("r1", "one", 5)));
        const other = track(h.registry.present(request("r2", "two", 6)));
        await flush();
        h.registry.onTabRemoved(5);
        await flush();
        expect(mine.value).toEqual(BROWSER_PROMPT);
        expect(other.value).toBe("pending");
    });

    it("after settling, a window removal or disconnect changes nothing more", async () => {
        const h = harness();
        const { outcome, page, win } = await openAndBind(h, "r1");
        page.deliver({ kind: "browserPrompt" });
        await flush();
        h.registry.onWindowRemoved(win.id);
        page.drop();
        await flush();
        expect(await outcome).toEqual(BROWSER_PROMPT);
        expect(h.windows.removed).toEqual([win.id]);
    });

    it("alive is a no-op", async () => {
        const h = harness();
        const { outcome, page } = await openAndBind(h, "r1");
        page.deliver({ kind: "alive" });
        await flush();
        expect(track(outcome).value).toBe("pending");
    });
});

// ---- abandon -----------------------------------------------------------------------------------

describe("NetworkAuthDialogs: abandon", () => {
    it("abandons one request, which gets browserPrompt, and updates the count of the others", async () => {
        const h = harness();
        const { page } = await openAndBind(h, "r1", "same");
        const second = track(h.registry.present(request("r2", "same")));
        await flush();

        h.registry.abandon("r1");
        await flush();
        expect(second.value).toBe("pending");
        expect(h.registry.pendingCount()).toBe(1);
        const last = page.posted[page.posted.length - 1] as { requestCount: number };
        expect(last.requestCount).toBe(1);
    });

    it("closes the window when the last request is abandoned", async () => {
        const h = harness();
        const { outcome, win } = await openAndBind(h, "r1");
        h.registry.abandon("r1");
        await flush();
        expect(await outcome).toEqual(BROWSER_PROMPT);
        expect(h.registry.pendingCount()).toBe(0);
        expect(h.windows.removed).toEqual([win.id]);
    });

    it("abandoning a request that is not open does nothing", async () => {
        const h = harness();
        await openAndBind(h, "r1");
        h.registry.abandon("unknown");
        h.registry.abandon(12345);
        expect(h.registry.pendingCount()).toBe(1);
    });

    it("a second present with the same requestId first answers the earlier wait with browserPrompt", async () => {
        const h = harness();
        const earlier = track(h.registry.present(request("dup", "k1")));
        await flush();
        h.registry.present(request("dup", "k2"));
        await flush();
        expect(earlier.value).toEqual(BROWSER_PROMPT);
    });

    it("closes a window that was abandoned before it was created", async () => {
        const h = harness({ hold: true });
        const outcome = track(h.registry.present(request("r1")));
        await flush();
        h.registry.abandon("r1");
        await flush();
        expect(outcome.value).toEqual(BROWSER_PROMPT);
        h.windows.creates[0].settle(true);
        await flush();
        expect(h.windows.removed).toEqual([h.windows.creates[0].id]);
        expect(h.registry.pendingCount()).toBe(0);
    });
});

// ---- stage 2: unlock hook and typed logins -----------------------------------------------------

// A locked dialog with a bound window
async function openLocked(h: ReturnType<typeof harness>, requestId = "lock1") {
    const outcome = h.registry.present(request(requestId, "lock" + requestId, 1, "locked"));
    await flush();
    const win = h.windows.creates[h.windows.creates.length - 1];
    const page = fakePort(senderFor(win.id, tokenOf(win)));
    h.registry.onPort(page.port);
    page.deliver({ kind: "hello", token: tokenOf(win) });
    await flush();
    return { outcome, page, win };
}

describe("NetworkAuthDialogs: unlock hook", () => {
    it("calls unlock only for a trusted, delayed unlock in locked mode", async () => {
        const unlock = vi.fn();
        const h = harness({}, { unlock });
        const outcome = h.registry.present(request("r1", "k", 1, "locked"));
        await flush();
        const win = h.windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();

        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).not.toHaveBeenCalled();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: false });
        expect(unlock).not.toHaveBeenCalled();
        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).toHaveBeenCalledTimes(1);
        expect(track(outcome).value).toBe("pending");
    });

    it("ignores unlock outside locked mode", async () => {
        const unlock = vi.fn();
        const h = harness({}, { unlock });
        await openAndBind(h, "r1");
        const { page } = await openAndBind(h, "r2", "k2");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).not.toHaveBeenCalled();
    });

    it("accepts unlock once per dialog until the context is updated again", async () => {
        let handle: any = null;
        const unlock = vi.fn(dialog => (handle = dialog));
        const h = harness({}, { unlock });
        const { page } = await openLocked(h);
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: true });
        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).toHaveBeenCalledTimes(1);

        // A failed unlock is reported by updating the context; the user may then try again
        handle.update(buildContext(challenge, "locked", [], false), []);
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).toHaveBeenCalledTimes(2);
    });

    it("setHooks installs a hook on a registry built without one", async () => {
        const h = harness();
        const unlock = vi.fn();
        h.registry.setHooks({ unlock });
        h.registry.present(request("lock2", "lock2", 1, "locked"));
        await flush();
        const win = h.windows.creates[h.windows.creates.length - 1];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: true });
        expect(unlock).toHaveBeenCalledTimes(1);
    });

    it("the handle lets the hook update the window, and finish the dialog", async () => {
        let handle: any = null;
        const h = harness({}, { unlock: dialog => (handle = dialog) });
        const outcome = h.registry.present(request("r1", "k", 1, "locked"));
        await flush();
        const win = h.windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "unlock", trusted: true });
        expect(handle.token).toBe(tokenOf(win));
        expect(handle.requestIds).toEqual(["r1"]);

        handle.update({ ...buildContext(challenge, "choose", views, true) }, [{ username: "x", password: "y" }]);
        const last = page.posted[page.posted.length - 1] as { rejected: boolean; requestCount: number; mode: string };
        expect(last.mode).toBe("choose");
        expect(last.rejected).toBe(true);
        expect(last.requestCount).toBe(1);

        handle.finish({ kind: "credentials", credentials: { username: "x", password: "y" }, entryIndex: 0 });
        expect(await outcome).toEqual({ kind: "credentials", credentials: { username: "x", password: "y" }, entryIndex: 0 });
        expect(h.windows.removed).toEqual([win.id]);
    });
});

describe("NetworkAuthDialogs: typed logins", () => {
    const withSaveTarget = (requestId: string, saveTarget: string | null, mode: NetworkAuthDialogMode = "manual") => {
        const base = request(requestId, "k" + requestId, 1, mode);
        return { ...base, context: { ...base.context, saveTarget } };
    };

    async function openWith(h: ReturnType<typeof harness>, req: DialogRequest) {
        const outcome = h.registry.present(req);
        await flush();
        const win = h.windows.creates[h.windows.creates.length - 1];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();
        return { outcome, page, win };
    }

    it("a trusted manual login settles every request with a manual outcome", async () => {
        const h = harness();
        const { page, outcome } = await openWith(h, request("m1", "km", 1, "manual"));
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "manual", username: "typed", password: "typed-pw", save: false, trusted: true });
        expect(await outcome).toEqual({
            kind: "manual",
            credentials: { username: "typed", password: "typed-pw" },
            save: false,
            requestIds: ["m1"]
        });
    });

    it("save is true only when the window has a save target", async () => {
        const h = harness();
        const withTarget = await openWith(h, withSaveTarget("s1", "Work.kdbx"));
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        withTarget.page.deliver({ kind: "manual", username: "u", password: "p", save: true, trusted: true });
        expect(await withTarget.outcome).toMatchObject({ kind: "manual", save: true });

        const noTarget = await openWith(h, withSaveTarget("s2", null));
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        noTarget.page.deliver({ kind: "manual", username: "u", password: "p", save: true, trusted: true });
        expect(await noTarget.outcome).toMatchObject({ kind: "manual", save: false });
    });

    it("a typed login is accepted in choose mode too", async () => {
        const h = harness();
        const { page, outcome } = await openWith(h, request("c1", "kc", 1, "choose"));
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: true });
        expect(await outcome).toMatchObject({ kind: "manual" });
    });

    it("refuses an empty login, an untrusted one, one that comes too early, and one in locked mode", async () => {
        const h = harness();
        const { page, outcome } = await openWith(h, request("e1", "ke", 1, "manual"));
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: true });
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "manual", username: "", password: "", save: false, trusted: true });
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: false });
        expect(track(outcome).value).toBe("pending");
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: true });
        expect(await outcome).toMatchObject({ kind: "manual", credentials: { username: "u", password: "p" } });
    });

    it("refuses a typed login in locked mode", async () => {
        const h = harness();
        const { page, outcome } = await openWith(h, request("l1", "kl", 1, "locked"));
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: true });
        expect(track(outcome).value).toBe("pending");
    });

    it("merged requests all receive the same manual outcome, listing every request id", async () => {
        const h = harness();
        const first = h.registry.present(request("a1", "same", 1, "manual"));
        const second = h.registry.present(request("a2", "same", 1, "manual"));
        await flush();
        const win = h.windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        h.registry.onPort(page.port);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);
        page.deliver({ kind: "manual", username: "u", password: "p", save: false, trusted: true });
        const [a, b] = [await first, await second];
        expect(a).toEqual(b);
        expect(a).toMatchObject({ kind: "manual", requestIds: ["a1", "a2"] });
        expect(a).toBe(b);
    });
});

// ---- token isolation ----------------------------------------------------------------------------

describe("NetworkAuthDialogs: per-dialog isolation", () => {
    it("choosing in one dialog answers only its requests", async () => {
        const h = harness();
        const one = await openAndBind(h, "r1", "one");
        const two = await openAndBind(h, "r2", "two");
        h.advance(NETWORK_AUTH_MIN_DECISION_MS);

        one.page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(await one.outcome).toMatchObject({ kind: "credentials" });
        expect(track(two.outcome).value).toBe("pending");
    });

    it("each dialog's port receives only its own context", async () => {
        const h = harness();
        const one = await openAndBind(h, "r1", "one");
        const two = await openAndBind(h, "r2", "two");
        expect(one.page.posted).toHaveLength(1);
        expect(two.page.posted).toHaveLength(1);
        expect(one.token).not.toBe(two.token);
    });
});
