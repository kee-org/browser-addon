import { describe, expect, it, vi } from "vitest";
import { RequestWatch } from "../background/networkAuthRequestWatch";
import {
    PENDING_SAVE_MS,
    PendingSaves,
    entryForSave,
    type PendingSaveLogin
} from "../background/networkAuthPendingSave";
import { DEFAULT_PASSWORD_FIELD_NAME, DEFAULT_USERNAME_FIELD_NAME } from "../common/model/Field";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const login: PendingSaveLogin = {
    url: "https://router.example:8443/admin?x=1#frag",
    realm: "Router",
    title: "router.example:8443",
    username: "typed-user",
    password: "typed-pw",
    dbFileName: "work.kdbx",
    groupUuid: "group-1"
};

// Browser events, as far as RequestWatch uses them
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
        completed: (requestId: string, statusCode: number) => [...completed].forEach(cb => cb({ requestId, statusCode })),
        errored: (requestId: string) => [...errored].forEach(cb => cb({ requestId, error: "net::ERR_FAILED" }))
    };
}

// Timers that run only when the test says so
function fakeSchedule() {
    const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
    return {
        schedule: (ms: number, fn: () => void) => {
            const timer = { ms, fn, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
        timers,
        runAll: () => {
            for (const t of timers.splice(0)) if (!t.cancelled) t.fn();
        }
    };
}

function setup(save = vi.fn(async (_login: PendingSaveLogin) => undefined)) {
    const events = fakeEvents();
    const watch = new RequestWatch(events.events);
    const timers = fakeSchedule();
    const pending = new PendingSaves(watch, save, timers.schedule);
    return { events, watch, timers, save, pending };
}

describe("entryForSave", () => {
    it("stores only the origin of the URL, the realm, and a username and a password field in that order", () => {
        const entry = entryForSave(login);
        expect(entry.URLs).toEqual(["https://router.example:8443"]);
        expect(entry.httpRealm).toBe("Router");
        expect(entry.title).toBe("router.example:8443");
        expect(entry.fields.map(f => [f.name, f.type, f.value])).toEqual([
            [DEFAULT_USERNAME_FIELD_NAME, "text", "typed-user"],
            [DEFAULT_PASSWORD_FIELD_NAME, "password", "typed-pw"]
        ]);
        expect(entry.fields.map(f => f.locators.map(l => l.type))).toEqual([["text"], ["password"]]);
    });

    it("gives an entry without URLs when the URL is invalid", () => {
        expect(entryForSave({ ...login, url: "not a url" }).URLs).toEqual([]);
    });
});

describe("PendingSaves", () => {
    it("saves once when the first request completes with a success status, and drops the others", async () => {
        const { events, pending, save } = setup();
        pending.add(["a", "b"], login);
        expect(events.listening()).toBe(2);

        events.completed("b", 200);
        await flush();
        expect(save).toHaveBeenCalledTimes(1);
        expect(save).toHaveBeenCalledWith(login);
        expect(pending.count()).toBe(0);
        expect(events.listening()).toBe(0);

        events.completed("a", 200);
        await flush();
        expect(save).toHaveBeenCalledTimes(1);
    });

    it("accepts any 2xx or 3xx status and nothing else", async () => {
        for (const status of [200, 204, 301, 399]) {
            const { events, pending, save } = setup();
            pending.add(["s" + status], login);
            events.completed("s" + status, status);
            await flush();
            expect(save).toHaveBeenCalledTimes(1);
        }
        for (const status of [0, 199, 400, 401, 407, 500]) {
            const { events, pending, save } = setup();
            pending.add(["s" + status], login);
            events.completed("s" + status, status);
            await flush();
            expect(save).not.toHaveBeenCalled();
            expect(pending.count()).toBe(0);
        }
    });

    it("a rejected status drops only that request, so another one can still save the login", async () => {
        const { events, pending, save } = setup();
        pending.add(["a", "b"], login);
        events.completed("a", 401);
        expect(pending.count()).toBe(1);
        events.completed("b", 302);
        await flush();
        expect(save).toHaveBeenCalledTimes(1);
    });

    it("an error for a request drops only that request and never saves", async () => {
        const { events, pending, save } = setup();
        pending.add(["a"], login);
        events.errored("a");
        await flush();
        expect(save).not.toHaveBeenCalled();
        expect(pending.count()).toBe(0);
        expect(events.listening()).toBe(0);
    });

    it("discard drops the request, and the login goes once no request is left", () => {
        const { events, pending, save } = setup();
        pending.add(["a", "b"], login);
        pending.discard("a");
        expect(pending.count()).toBe(1);
        pending.discard("b");
        expect(pending.count()).toBe(0);
        expect(events.listening()).toBe(0);
        events.completed("b", 200);
        expect(save).not.toHaveBeenCalled();
    });

    it("drops everything still pending after the timeout", async () => {
        const { events, pending, save, timers } = setup();
        pending.add(["a"], login);
        expect(timers.timers).toHaveLength(1);
        expect(timers.timers[0].ms).toBe(PENDING_SAVE_MS);
        timers.runAll();
        expect(pending.count()).toBe(0);
        expect(events.listening()).toBe(0);
        events.completed("a", 200);
        await flush();
        expect(save).not.toHaveBeenCalled();
    });

    it("a save that fails is caught and never thrown", async () => {
        const save = vi.fn(async () => {
            throw new Error("KeePassRPC said no");
        });
        const { events, pending } = setup(save);
        pending.add(["a"], login);
        expect(() => events.completed("a", 200)).not.toThrow();
        await flush();
        expect(save).toHaveBeenCalledTimes(1);
    });

    it("a save function that throws synchronously is caught too", () => {
        const save = vi.fn(() => {
            throw new Error("boom");
        });
        const { events, pending } = setup(save as any);
        pending.add(["a"], login);
        expect(() => events.completed("a", 200)).not.toThrow();
    });

    it("adding the same request again replaces its earlier pending login", async () => {
        const { events, pending, save } = setup();
        pending.add(["a"], login);
        pending.add(["a"], { ...login, username: "other" });
        expect(pending.count()).toBe(1);
        events.completed("a", 200);
        await flush();
        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0].username).toBe("other");
    });
});
