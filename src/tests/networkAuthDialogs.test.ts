import { beforeEach, describe, expect, it, vi } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { NETWORK_AUTH_MIN_DECISION_MS } from "../common/networkAuthMessages";

// Entries for a host. Each has a username and a password, and the password is "pw-<host>".
const entryFor = (host: string, httpRealm = "") =>
    new Entry({
        uuid: host + httpRealm,
        title: host,
        URLs: ["https://" + host + "/"],
        httpRealm,
        fields: [
            new Field({ name: "Username", type: "text", value: "user@" + host, locators: [new Locator({ type: "text" })] }),
            new Field({ name: "Password", type: "password", value: "pw-" + host, locators: [new Locator({ type: "password" })] })
        ]
    });

vi.mock("../background/KF", () => ({
    kee: {
        store: { state: { connected: true, ActiveKeePassDatabaseIndex: 0 } },
        // Two matches per site so that neither request is auto-submitted
        findLogins: vi.fn(async (url: string) => {
            const host = new URL(url).hostname;
            return [entryFor(host), entryFor("second." + host)];
        })
    }
}));

const { configManager } = await import("../common/ConfigManager");
const { NetworkAuth } = await import("../background/NetworkAuth");
const { NetworkAuthDialogs } = await import("../background/networkAuthDialogs");
const { RequestWatch } = await import("../background/networkAuthRequestWatch");
const { AnsweredRequests } = await import("../background/networkAuthAnswers");
const { kee } = await import("../background/KF");

const PAGE = "chrome-extension://ext-id/dist/dialogs/NetworkAuth.html";
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const tokenN = (n: number) => "B".repeat(20) + String(n).padStart(2, "0");
const tokenOf = (win: { url: string }) => win.url.split("#t=")[1];

// ---- fakes --------------------------------------------------------------------------------------

function fakeWindows() {
    let nextId = 500;
    const creates: { id: number; url: string; size: any; settle(ok: boolean): void }[] = [];
    const removed: number[] = [];
    const state = { hold: false };
    const api = {
        create: vi.fn(
            (url: string, size: any) =>
                new Promise<number>((resolve, reject) => {
                    const id = nextId++;
                    creates.push({ id, url, size, settle: ok => (ok ? resolve(id) : reject(new Error("no window"))) });
                    if (!state.hold) resolve(id);
                })
        ),
        remove: vi.fn(async (id: number) => {
            removed.push(id);
        }),
        parentBounds: vi.fn(async () => null)
    };
    return { api, creates, removed, state };
}

function fakeEvents() {
    const completed = new Set<(d: any) => void>();
    const errored = new Set<(d: any) => void>();
    return {
        events: {
            onCompleted: {
                addListener: (cb: (d: any) => void) => completed.add(cb),
                removeListener: (cb: (d: any) => void) => completed.delete(cb)
            },
            onErrorOccurred: {
                addListener: (cb: (d: any) => void) => errored.add(cb),
                removeListener: (cb: (d: any) => void) => errored.delete(cb)
            }
        },
        listening: () => completed.size + errored.size,
        fireErrored: (d: any) => [...errored].forEach(cb => cb(d)),
        fireCompleted: (d: any) => [...completed].forEach(cb => cb(d))
    };
}

function fakePort(sender: any) {
    const posted: any[] = [];
    let onMessage: ((m: unknown) => void) | null = null;
    let onDisconnect: (() => void) | null = null;
    return {
        sender,
        posted,
        port: {
            sender,
            postMessage: (m: any) => {
                posted.push(m);
            },
            onMessage: { addListener: (f: any) => (onMessage = f) },
            onDisconnect: { addListener: (f: any) => (onDisconnect = f) }
        },
        deliver: (m: unknown) => onMessage?.(m),
        drop: () => onDisconnect?.()
    };
}

const senderFor = (windowId: number, token: string, overrides: Record<string, unknown> = {}) => ({
    id: "ext-id",
    url: PAGE + "#t=" + token,
    frameId: 0,
    tab: { windowId },
    ...overrides
});

// Records the outcome of a pending challenge
function track<T>(p: Promise<T>) {
    const state: { done: boolean; value: T | undefined } = { done: false, value: undefined };
    p.then(v => {
        state.done = true;
        state.value = v;
    });
    return state;
}

let clock = 0;
let counter = 0;
let dbOpen = true;
let timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
const unlock = vi.fn(async () => undefined);
const addEntry = vi.fn(async () => undefined);
const target = { dbName: "Work", dbFileName: "work.kdbx", groupUuid: "group-1" };
let windows: ReturnType<typeof fakeWindows>;
let events: ReturnType<typeof fakeEvents>;
let answers: InstanceType<typeof AnsweredRequests>;
let netAuth: InstanceType<typeof NetworkAuth>;
const ports: ReturnType<typeof fakePort>[] = [];

beforeEach(() => {
    clock = 10000;
    counter = 0;
    windows = fakeWindows();
    events = fakeEvents();
    answers = new AnsweredRequests();
    ports.length = 0;
    configManager.current = {
        ...(configManager.current ?? {}),
        autoSubmitNetworkAuthWithSingleMatch: true,
        networkAuthOfferUnlockAndSave: true,
        expiredEntriesMode: "remind"
    } as any;
    (kee.findLogins as any).mockClear();
    dbOpen = true;
    timers = [];
    addEntry.mockClear();
    unlock.mockReset();
    unlock.mockResolvedValue(undefined);
    netAuth = new NetworkAuth({
        dialogs: new NetworkAuthDialogs({
            windows: windows.api,
            runtimeId: "ext-id",
            pageUrl: PAGE,
            newToken: () => tokenN(++counter),
            now: () => clock
        }),
        requestWatch: new RequestWatch(events.events),
        answers,
        unlock,
        isDatabaseOpen: () => dbOpen,
        saveTarget: () => target,
        addEntry,
        schedule: (ms, fn) => {
            const timer = { ms, fn, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        }
    });
});

// Runs the scheduled timers that are due (the fake clock does not advance on its own)
function runTimers() {
    const due = timers.splice(0).filter(t => !t.cancelled);
    for (const t of due) t.fn();
}

const top = (requestId: string | number, extra: Record<string, unknown> = {}) => ({
    requestId,
    url: "https://router.example/",
    realm: "Router",
    frameId: 0,
    type: "main_frame",
    tabId: 1,
    ...extra
});
const embedded = (requestId: string | number) => ({
    requestId,
    url: "https://tracker.other.test/pixel",
    realm: "Ads",
    frameId: 0,
    type: "image",
    tabId: 1,
    initiator: "https://router.example"
});

// Connects the chooser window at windows.creates[index] with a valid hello. Returns its port.
async function bindWindow(index = windows.creates.length - 1) {
    const win = windows.creates[index];
    const token = tokenOf(win);
    const page = fakePort(senderFor(win.id, token));
    ports.push(page);
    netAuth.onDialogPort(page.port as any);
    page.deliver({ kind: "hello", token });
    await flush();
    return page;
}

// Starts a challenge and waits until it is settled or has opened its window
async function challenge(details: any) {
    const result = track(netAuth.provideCredentialsAsync(details));
    await flush();
    return result;
}

// Delivers a trusted choice after the minimum delay has passed
async function choose(page: ReturnType<typeof fakePort>, index: number) {
    clock += NETWORK_AUTH_MIN_DECISION_MS;
    page.deliver({ kind: "choose", index, trusted: true });
    await flush();
}

// ---- auto-submit --------------------------------------------------------------------------------

describe("NetworkAuth automatic answers", () => {
    it("auto-submits a single match without opening a window", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([entryFor("router.example")]);
        const result = await challenge(top("auto1"));
        expect(result.value).toEqual({ authCredentials: { username: "user@router.example", password: "pw-router.example" } });
        expect(windows.creates).toHaveLength(0);
    });

    it("the same requestId asked again opens a dialog marked rejected, and the old answer is not repeated", async () => {
        (kee.findLogins as any).mockResolvedValue([entryFor("router.example")]);
        const first = await challenge(top("r9"));
        expect(first.value?.authCredentials).toBeDefined();

        await challenge(top("r9"));
        expect(windows.creates).toHaveLength(1);
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ kind: "context", rejected: true });
        (kee.findLogins as any).mockReset();
    });

    it("findLogins rejecting resolves with cancel false and opens nothing", async () => {
        (kee.findLogins as any).mockRejectedValueOnce(new Error("kpRPC down"));
        const result = await challenge(top("f1"));
        expect(result.value).toEqual({ cancel: false });
        expect(windows.creates).toHaveLength(0);
    });

    it("a sub-frame challenge with one match is never answered automatically, but it reaches the dialog", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([entryFor("tracker.other.test")]);
        const result = track(netAuth.provideCredentialsAsync(embedded("e1")));
        await flush();
        expect(result.done).toBe(false);
        expect(windows.creates).toHaveLength(1);
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ embedded: true, pageHost: "router.example" });
    });
});

// ---- the dialog ---------------------------------------------------------------------------------

describe("NetworkAuth chooser dialog", () => {
    it("sends display rows and never a password, in any message", async () => {
        const result = await challenge(top("p1"));
        expect(result.done).toBe(false);
        const page = await bindWindow(0);
        const everything = JSON.stringify(page.posted);
        expect(page.posted).toHaveLength(1);
        expect(everything).not.toMatch(/pw-|password/i);
        expect(page.posted[0].entries).toHaveLength(2);
        expect(page.posted[0].entries[0]).toEqual(expect.objectContaining({ index: 0, username: "user@router.example" }));
    });

    it("a proxy challenge sends the proxy host with its port", async () => {
        await challenge(top("pr1", { isProxy: true, challenger: { host: "proxy.example", port: 3128 } }));
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ isProxy: true, proxyHost: "proxy.example:3128" });
    });

    it("lists the entries whose httpRealm matches the realm first", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([entryFor("a.example", "Other"), entryFor("b.example", "Router")]);
        await challenge(top("realm1"));
        const page = await bindWindow(0);
        expect(page.posted[0].entries.map((e: any) => e.title)).toEqual(["b.example", "a.example"]);
    });

    it("a trusted choice answers with that row's credentials, and both requests of a shared window get them", async () => {
        (kee.findLogins as any).mockResolvedValue([entryFor("router.example"), entryFor("second.router.example")]);
        const first = track(netAuth.provideCredentialsAsync(top("s1")));
        const second = track(netAuth.provideCredentialsAsync(top("s2")));
        await flush();
        expect(windows.creates).toHaveLength(1);
        const page = await bindWindow(0);
        expect(page.posted[page.posted.length - 1].requestCount).toBe(2);

        await choose(page, 1);
        expect(first.value).toEqual({ authCredentials: { username: "user@second.router.example", password: "pw-second.router.example" } });
        expect(second.value).toEqual(first.value);
        expect(windows.removed).toEqual([windows.creates[0].id]);
        (kee.findLogins as any).mockReset();
    });

    it("choosing in one dialog answers only its own requests", async () => {
        await challenge(top("one"));
        const other = track(netAuth.provideCredentialsAsync(embedded("two")));
        await flush();
        expect(windows.creates).toHaveLength(2);
        expect(tokenOf(windows.creates[0])).not.toBe(tokenOf(windows.creates[1]));

        const page = await bindWindow(0);
        await choose(page, 0);
        expect(other.done).toBe(false);
        expect(windows.removed).toEqual([windows.creates[0].id]);
    });

    it("an untrusted, too early, out of range or repeated choice is ignored", async () => {
        const result = track(netAuth.provideCredentialsAsync(top("c1")));
        await flush();
        const page = await bindWindow(0);

        page.deliver({ kind: "choose", index: 0, trusted: false });
        page.deliver({ kind: "choose", index: 0, trusted: true });
        page.deliver({ kind: "choose", index: 5, trusted: true });
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "choose", index: 7, trusted: true });
        await flush();
        expect(result.done).toBe(false);

        page.deliver({ kind: "choose", index: 1, trusted: true });
        await flush();
        expect(result.value).toEqual({ authCredentials: { username: "user@second.router.example", password: "pw-second.router.example" } });

        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(result.value).toEqual({ authCredentials: { username: "user@second.router.example", password: "pw-second.router.example" } });
    });

    it("the dialog's own browserPrompt answer makes Kee leave the request alone", async () => {
        const result = track(netAuth.provideCredentialsAsync(top("b1")));
        await flush();
        const page = await bindWindow(0);
        page.deliver({ kind: "browserPrompt" });
        await flush();
        expect(result.value).toEqual({ cancel: false });
        expect(answers.wasAnswered("b1")).toBe(false);
    });

    it("closing the window or disconnecting the port resolves cancel false", async () => {
        const closed = track(netAuth.provideCredentialsAsync(top("w1", { tabId: 1 })));
        await flush();
        const page = await bindWindow(0);
        page.drop();
        await flush();
        expect(closed.value).toEqual({ cancel: false });

        const removed = track(netAuth.provideCredentialsAsync(top("w2", { url: "https://other.example/" })));
        await flush();
        (netAuth as any).dialogs.onWindowRemoved(windows.creates[1].id);
        await flush();
        expect(removed.value).toEqual({ cancel: false });
    });

    it("a window hello sent before the window was created binds once it exists", async () => {
        windows.state.hold = true;
        const result = track(netAuth.provideCredentialsAsync(top("h1")));
        await flush();
        const win = windows.creates[0];
        const page = fakePort(senderFor(win.id, tokenOf(win)));
        ports.push(page);
        netAuth.onDialogPort(page.port as any);
        page.deliver({ kind: "hello", token: tokenOf(win) });
        await flush();
        expect(page.posted).toHaveLength(0);

        win.settle(true);
        await flush();
        expect(page.posted).toHaveLength(1);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "choose", index: 0, trusted: true });
        await flush();
        expect(result.value).toMatchObject({ authCredentials: { username: "user@router.example" } });
        windows.state.hold = false;
    });
});

// ---- hostile or mistaken windows ----------------------------------------------------------------

describe("NetworkAuth dialog port binding", () => {
    it("ignores a hello with a wrong token, a token from another window, a wrong URL or runtime id, or a sub-frame", async () => {
        await challenge(top("x1"));
        await challenge(embedded("x2"));
        const [mine, other] = windows.creates;
        const token = tokenOf(mine);

        // [sender, token sent in the hello]
        const cases: Array<[any, string]> = [
            [senderFor(mine.id, token), tokenN(99)],
            [senderFor(mine.id, token), tokenOf(other)],
            [senderFor(other.id, token), token],
            [senderFor(mine.id, token, { url: "chrome-extension://ext-id/dist/x.html#t=" + token }), token],
            [senderFor(mine.id, token, { id: "someone-else" }), token],
            [senderFor(mine.id, token, { frameId: 2 }), token]
        ];
        for (const [sender, helloToken] of cases) {
            const page = fakePort(sender);
            netAuth.onDialogPort(page.port as any);
            page.deliver({ kind: "hello", token: helloToken });
            await flush();
            expect(page.posted).toHaveLength(0);
            clock += NETWORK_AUTH_MIN_DECISION_MS;
            page.deliver({ kind: "choose", index: 0, trusted: true });
            expect(page.posted).toHaveLength(0);
        }
        // The genuine window still binds, and no rejected sender ever decided anything
        const real = await bindWindow(0);
        expect(real.posted).toHaveLength(1);
        expect(events.listening()).toBe(2);
    });

    it("a port that never bound cannot decide anything", async () => {
        const result = track(netAuth.provideCredentialsAsync(top("u1")));
        await flush();
        const stranger = fakePort(senderFor(windows.creates[0].id, tokenOf(windows.creates[0])));
        netAuth.onDialogPort(stranger.port as any);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        stranger.deliver({ kind: "choose", index: 0, trusted: true });
        stranger.deliver({ kind: "browserPrompt" });
        await flush();
        expect(result.done).toBe(false);
    });
});

// ---- browser events -----------------------------------------------------------------------------

describe("NetworkAuth request watch", () => {
    it("the browser abandoning the request closes the window and resolves cancel false", async () => {
        const result = track(netAuth.provideCredentialsAsync(top("err1")));
        await flush();
        expect(events.listening()).toBe(2);
        events.fireErrored({ requestId: "err1", error: "net::ERR_ABORTED" });
        await flush();
        expect(result.value).toEqual({ cancel: false });
        expect(windows.removed).toEqual([windows.creates[0].id]);
        expect(events.listening()).toBe(0);
    });

    it("the browser completing the request also ends the wait", async () => {
        const result = track(netAuth.provideCredentialsAsync(top("done1")));
        await flush();
        events.fireCompleted({ requestId: "done1", statusCode: 200 });
        await flush();
        expect(result.value).toEqual({ cancel: false });
    });
});

// ---- stage 2: unlock, typed logins and saving after the server accepts ---------------------------

const storedPassword = /pw-|typed-pw/;

describe("NetworkAuth unlock and typed logins", () => {
    it("offers to unlock a locked database for the page's own request", async () => {
        dbOpen = false;
        const result = track(netAuth.provideCredentialsAsync(top("lk1")));
        await flush();
        expect(windows.creates).toHaveLength(1);
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ mode: "locked", entries: [], saveTarget: null });
        expect(result.done).toBe(false);
    });

    it("never offers to unlock for an embedded request, which gets cancel false", async () => {
        dbOpen = false;
        const result = track(netAuth.provideCredentialsAsync(embedded("lk2")));
        await flush();
        expect(result.value).toEqual({ cancel: false });
        expect(windows.creates).toHaveLength(0);
    });

    it("the setting turns both offers off", async () => {
        configManager.current = { ...configManager.current, networkAuthOfferUnlockAndSave: false } as any;
        dbOpen = false;
        const locked = track(netAuth.provideCredentialsAsync(top("off1")));
        await flush();
        expect(locked.value).toEqual({ cancel: false });

        dbOpen = true;
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const manual = track(netAuth.provideCredentialsAsync(top("off2")));
        await flush();
        expect(manual.value).toEqual({ cancel: false });
        expect(windows.creates).toHaveLength(0);
    });

    it("unlocking shows the matches once the database opens, without answering by itself", async () => {
        dbOpen = false;
        unlock.mockImplementation(async () => {
            dbOpen = true;
        });
        (kee.findLogins as any).mockResolvedValueOnce([entryFor("router.example")]);
        const result = track(netAuth.provideCredentialsAsync(top("u1")));
        await flush();
        const page = await bindWindow(0);

        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "unlock", trusted: true });
        await flush();
        await flush();
        expect(unlock).toHaveBeenCalledTimes(1);
        expect(page.posted.some(m => m.mode === "locked" && m.unlocking === true)).toBe(true);
        expect(page.posted[page.posted.length - 1]).toMatchObject({ mode: "choose", unlocking: false });
        expect(page.posted[page.posted.length - 1].entries).toHaveLength(1);
        expect(result.done).toBe(false);
        expect(JSON.stringify(page.posted)).not.toMatch(storedPassword);
    });

    it("keeps polling the database after unlock, and shows a typed-login form when nothing matches", async () => {
        dbOpen = false;
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const result = track(netAuth.provideCredentialsAsync(top("u2")));
        await flush();
        const page = await bindWindow(0);

        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "unlock", trusted: true });
        await flush();
        expect(timers).toHaveLength(1);
        runTimers();
        await flush();
        expect(page.posted[page.posted.length - 1]).toMatchObject({ mode: "locked", unlocking: true });

        dbOpen = true;
        runTimers();
        await flush();
        expect(page.posted[page.posted.length - 1]).toMatchObject({ mode: "manual", saveTarget: "Work", entries: [] });
        expect(result.done).toBe(false);
    });

    it("gives up waiting for the database and returns the window to the locked state", async () => {
        dbOpen = false;
        const result = track(netAuth.provideCredentialsAsync(top("u3")));
        await flush();
        const page = await bindWindow(0);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "unlock", trusted: true });
        await flush();
        for (let i = 0; i < 1200; i++) runTimers();
        await flush();
        expect(page.posted[page.posted.length - 1]).toMatchObject({ mode: "locked", unlocking: false });
        expect(result.done).toBe(false);
    });

    it("a failed unlock is reported and can be tried again", async () => {
        dbOpen = false;
        unlock.mockRejectedValueOnce(new Error("no vault"));
        const result = track(netAuth.provideCredentialsAsync(top("u4")));
        await flush();
        const page = await bindWindow(0);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "unlock", trusted: true });
        await flush();
        expect(page.posted[page.posted.length - 1]).toMatchObject({ mode: "locked", unlocking: false });
        expect(result.done).toBe(false);
        expect(timers).toHaveLength(0);

        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "unlock", trusted: true });
        await flush();
        expect(unlock).toHaveBeenCalledTimes(2);
    });

    it("a typed login is saved only after the server accepts it, once", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const result = track(netAuth.provideCredentialsAsync(top("m1")));
        await flush();
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ mode: "manual", saveTarget: "Work" });

        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(result.value).toEqual({ authCredentials: { username: "typed-user", password: "typed-pw" } });
        expect(answers.wasAnswered("m1")).toBe(true);
        expect(addEntry).not.toHaveBeenCalled();

        events.fireCompleted({ requestId: "m1", statusCode: 200 });
        await flush();
        expect(addEntry).toHaveBeenCalledTimes(1);
        const [entry, groupUuid, dbFileName] = addEntry.mock.calls[0] as any[];
        expect(groupUuid).toBe("group-1");
        expect(dbFileName).toBe("work.kdbx");
        expect(entry.URLs).toEqual(["https://router.example"]);
        expect(entry.httpRealm).toBe("Router");
        expect(entry.fields.map((f: any) => [f.name, f.type, f.value])).toEqual([
            ["Username", "text", "typed-user"],
            ["Password", "password", "typed-pw"]
        ]);
        events.fireCompleted({ requestId: "m1", statusCode: 200 });
        await flush();
        expect(addEntry).toHaveBeenCalledTimes(1);
        expect(events.listening()).toBe(0);
    });

    it("a 401 or an error for the typed login never saves it", async () => {
        (kee.findLogins as any).mockResolvedValue([]);
        const rejected = track(netAuth.provideCredentialsAsync(top("m2")));
        await flush();
        const page = await bindWindow(0);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(rejected.done).toBe(true);
        events.fireCompleted({ requestId: "m2", statusCode: 401 });
        await flush();

        const errored = track(netAuth.provideCredentialsAsync(top("m3", { url: "https://router.example/other" })));
        await flush();
        const page2 = await bindWindow(1);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page2.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(errored.done).toBe(true);
        events.fireErrored({ requestId: "m3", error: "net::ERR_FAILED" });
        await flush();

        expect(addEntry).not.toHaveBeenCalled();
        (kee.findLogins as any).mockReset();
        (kee.findLogins as any).mockImplementation(async (url: string) => {
            const host = new URL(url).hostname;
            return [entryFor(host), entryFor("second." + host)];
        });
    });

    it("a request raised again after a typed login discards the save", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const first = track(netAuth.provideCredentialsAsync(top("m4")));
        await flush();
        const page = await bindWindow(0);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(first.done).toBe(true);

        // The server rejected the login, so the browser asks again with the same request id
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const again = track(netAuth.provideCredentialsAsync(top("m4")));
        await flush();
        expect(windows.creates).toHaveLength(2);
        const page2 = await bindWindow(1);
        expect(page2.posted[0]).toMatchObject({ mode: "manual", rejected: true });

        events.fireCompleted({ requestId: "m4", statusCode: 200 });
        await flush();
        expect(addEntry).not.toHaveBeenCalled();
        expect(again.done).toBe(true);
    });

    it("a proxy challenge never offers a save target, so a typed login is not saved", async () => {
        (kee.findLogins as any).mockResolvedValueOnce([]);
        const proxyDetails = top("p1", { isProxy: true, challenger: { host: "proxy.example", port: 3128 } });
        const result = track(netAuth.provideCredentialsAsync(proxyDetails));
        await flush();
        const page = await bindWindow(0);
        expect(page.posted[0]).toMatchObject({ mode: "manual", isProxy: true, saveTarget: null });
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(result.value).toEqual({ authCredentials: { username: "typed-user", password: "typed-pw" } });
        events.fireCompleted({ requestId: "p1", statusCode: 200 });
        await flush();
        expect(addEntry).not.toHaveBeenCalled();
    });

    it("merged typed logins save once, when any one of the requests is accepted", async () => {
        (kee.findLogins as any).mockResolvedValue([]);
        const a = track(netAuth.provideCredentialsAsync(top("ma1")));
        const b = track(netAuth.provideCredentialsAsync(top("ma2")));
        await flush();
        expect(windows.creates).toHaveLength(1);
        const page = await bindWindow(0);
        clock += NETWORK_AUTH_MIN_DECISION_MS;
        page.deliver({ kind: "manual", username: "typed-user", password: "typed-pw", save: true, trusted: true });
        await flush();
        expect(a.value).toEqual(b.value);
        events.fireCompleted({ requestId: "ma2", statusCode: 303 });
        await flush();
        events.fireCompleted({ requestId: "ma1", statusCode: 200 });
        await flush();
        expect(addEntry).toHaveBeenCalledTimes(1);
        expect(events.listening()).toBe(0);
        (kee.findLogins as any).mockReset();
        (kee.findLogins as any).mockImplementation(async (url: string) => {
            const host = new URL(url).hostname;
            return [entryFor(host), entryFor("second." + host)];
        });
    });
});
