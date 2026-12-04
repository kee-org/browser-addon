// Sign-in flow persistence: write-through to a store, restore after a restart, and the default
// chrome.storage.session store. Uses an injected clock and an in-memory fake store.
import { afterEach, describe, expect, it, vi } from "vitest";

import { KeeLog } from "../common/Logger";
import { SignInFlowTracker } from "../background/signInFlow";
import type { SignInFlow, SignInFlowStore } from "../background/signInFlow";
import type { FlowEntryRef } from "../common/signInFlowTypes";

const ENTRY_A: FlowEntryRef = { uuid: "uuid-a", dbFileName: "db1.kdbx" };
const ENTRY_B: FlowEntryRef = { uuid: "uuid-b", dbFileName: "db1.kdbx" };
const SITE_A = "https://a.example.com/login";
const SITE_OTHER = "https://other.org/signin";
const START = 1_000_000_000;
const MIN = 60_000;

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

// A flow as it would have been stored, with the given timestamps.
function storedFlow(overrides: Partial<SignInFlow> = {}): SignInFlow {
    return {
        site: "example.com",
        sites: ["example.com"],
        startedAt: START,
        updatedAt: START,
        steps: [],
        stepCount: 0,
        autoSubmitCount: 0,
        ...overrides
    };
}

function fakeStore(initial?: Record<string, unknown>) {
    const saves: Record<string, SignInFlow>[] = [];
    let stored = initial === undefined ? undefined : (clone(initial) as Record<string, SignInFlow>);
    const store: SignInFlowStore = {
        load: vi.fn(async () => (stored === undefined ? undefined : clone(stored))),
        save: vi.fn(async flows => {
            saves.push(clone(flows));
            stored = clone(flows);
        })
    };
    return { store, saves };
}

function setup(store?: SignInFlowStore) {
    let t = START;
    const tracker = new SignInFlowTracker(() => t, { store });
    return {
        tracker,
        advance: (ms: number) => {
            t += ms;
        },
        now: () => t
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("SignInFlowTracker: write-through", () => {
    it("saves the whole map keyed by tab id after a mutation", async () => {
        const { store, saves } = fakeStore();
        const { tracker } = setup(store);
        await tracker.restore();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.stepSubmitted(2, SITE_OTHER, {
            url: SITE_OTHER,
            formSignature: "sig",
            roles: ["username"],
            autoSubmitted: false
        });
        await settle();
        expect(saves).toHaveLength(1);
        expect(Object.keys(saves[0]).sort()).toEqual(["1", "2"]);
        expect(saves[0]["1"]).toMatchObject({
            site: "example.com",
            entry: { uuid: ENTRY_A.uuid, origin: "filled" }
        });
        expect(saves[0]["2"].site).toBe("other.org");
    });

    it("makes one save for a burst of mutations in the same turn", async () => {
        const { store, saves } = fakeStore();
        const { tracker } = setup(store);
        await tracker.restore();
        for (let i = 0; i < 10; i++) {
            tracker.stepSubmitted(1, SITE_A, {
                url: SITE_A,
                formSignature: "sig" + i,
                roles: ["password"],
                autoSubmitted: false
            });
        }
        await settle();
        expect(saves).toHaveLength(1);
        expect(saves[0]["1"].stepCount).toBe(10);
    });

    it("saves again for a mutation in a later turn", async () => {
        const { store, saves } = fakeStore();
        const { tracker } = setup(store);
        await tracker.restore();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        await settle();
        tracker.forget(1);
        await settle();
        expect(saves).toHaveLength(2);
        expect(saves[1]).toEqual({});
    });

    it("saves an empty map on clearAll", async () => {
        const { store, saves } = fakeStore();
        const { tracker } = setup(store);
        await tracker.restore();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        await settle();
        tracker.clearAll();
        await settle();
        expect(saves[saves.length - 1]).toEqual({});
    });

    it("writes when a stale flow is discarded", async () => {
        const { store, saves } = fakeStore();
        const { tracker, advance } = setup(store);
        await tracker.restore();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        await settle();
        advance(11 * MIN);
        expect(tracker.flowFor(1)).toBeUndefined();
        await settle();
        expect(saves).toHaveLength(2);
        expect(saves[1]).toEqual({});
    });

    it("does not throw from a mutation when the save rejects", async () => {
        const debug = vi.spyOn(KeeLog, "debug").mockImplementation(() => undefined);
        const { store } = fakeStore();
        store.save = vi.fn(async () => {
            throw new Error("quota exceeded");
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(() => tracker.entryFilled(1, SITE_A, ENTRY_A, "filled")).not.toThrow();
        await settle();
        expect(tracker.flowFor(1)).toBeDefined();
        expect(debug).toHaveBeenCalled();
        expect(debug.mock.calls.map(c => c[0]).join("\n")).not.toContain("alice");
    });

    it("does not throw from a mutation when the save throws synchronously", async () => {
        vi.spyOn(KeeLog, "debug").mockImplementation(() => undefined);
        const { store } = fakeStore();
        store.save = vi.fn(() => {
            throw new Error("boom");
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(() => tracker.entryFilled(1, SITE_A, ENTRY_A, "filled")).not.toThrow();
        await settle();
    });
});

describe("SignInFlowTracker: restore", () => {
    it("loads fresh flows", async () => {
        const { store } = fakeStore({
            "3": storedFlow({ entry: { ...ENTRY_A, origin: "filled", site: "example.com" } })
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(tracker.flowFor(3)?.entry?.uuid).toBe(ENTRY_A.uuid);
        expect(tracker.hintFor(3, SITE_A)?.entry).toMatchObject({ uuid: ENTRY_A.uuid });
    });

    it("drops flows past the idle time", async () => {
        const { store } = fakeStore({
            "4": storedFlow({ updatedAt: START - 10 * MIN - 1 })
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(tracker.flowFor(4)).toBeUndefined();
    });

    it("drops flows past the maximum age even when recently updated", async () => {
        const { store } = fakeStore({
            "5": storedFlow({ startedAt: START - 30 * MIN - 1, updatedAt: START })
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(tracker.flowFor(5)).toBeUndefined();
    });

    it("drops completed flows past the grace period", async () => {
        const { store } = fakeStore({
            "6": storedFlow({ completedAt: START - 60_001 })
        });
        const { tracker } = setup(store);
        await tracker.restore();
        expect(tracker.flowFor(6)).toBeUndefined();
    });

    it("does not overwrite a flow that already exists in memory", async () => {
        const { store, saves } = fakeStore({
            "1": storedFlow({ entry: { ...ENTRY_B, origin: "filled", site: "example.com" } })
        });
        const { tracker } = setup(store);
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        await tracker.restore();
        expect(tracker.flowFor(1)?.entry?.uuid).toBe(ENTRY_A.uuid);
        // The write held back during the load is made once the load has finished.
        await settle();
        expect(saves).toHaveLength(1);
        expect(saves[0]["1"].entry?.uuid).toBe(ENTRY_A.uuid);
    });

    it("ignores malformed stored entries", async () => {
        const valid = storedFlow({
            steps: [
                null,
                "bad",
                { site: "example.com", url: "", formSignature: "s", roles: [], autoSubmitted: false, at: START }
            ] as unknown as SignInFlow["steps"]
        });
        const { store } = fakeStore({
            "1": null,
            "2": "text",
            "3": { startedAt: "soon", updatedAt: START, site: "x", sites: [], steps: [] },
            "6": [],
            "7": { ...storedFlow(), sites: "example.com" },
            "8": { ...storedFlow(), stepCount: undefined },
            "9": valid,
            "not-a-number": storedFlow()
        });
        const { tracker } = setup(store);
        await tracker.restore();
        for (const id of [1, 2, 3, 6, 7, 8]) expect(tracker.flowFor(id)).toBeUndefined();
        expect(tracker.flowFor(9)?.steps).toHaveLength(1);
        expect(() => tracker.hintFor(9, SITE_A)).not.toThrow();
    });

    it("loads only once when called again", async () => {
        const { store } = fakeStore({ "3": storedFlow() });
        const { tracker } = setup(store);
        await tracker.restore();
        await tracker.restore();
        expect(store.load).toHaveBeenCalledTimes(1);
    });

    it("still works when the load fails", async () => {
        vi.spyOn(KeeLog, "warn").mockImplementation(() => undefined);
        const { store } = fakeStore();
        store.load = vi.fn(async () => {
            throw new Error("unavailable");
        });
        const { tracker } = setup(store);
        await expect(tracker.restore()).resolves.toBeUndefined();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        expect(tracker.flowFor(1)).toBeDefined();
    });

    it("does not write back when nothing changed during the load", async () => {
        const { store, saves } = fakeStore({ "3": storedFlow() });
        const { tracker } = setup(store);
        await tracker.restore();
        await settle();
        expect(saves).toHaveLength(0);
    });
});

describe("default chrome.storage.session store", () => {
    afterEach(() => {
        vi.mocked(chrome.storage.session.get).mockImplementation(async () => ({}));
        vi.mocked(chrome.storage.session.set).mockImplementation(async () => undefined);
    });

    it("keeps flows across a fresh module load", async () => {
        const mem = new Map<string, unknown>();
        vi.mocked(chrome.storage.session.get).mockImplementation(async (key: any) => ({
            [key]: mem.get(key)
        }));
        vi.mocked(chrome.storage.session.set).mockImplementation(async (items: any) => {
            for (const [k, v] of Object.entries(items)) mem.set(k, clone(v));
        });

        vi.resetModules();
        const first = await import("../background/signInFlow");
        await first.signInFlow.restore();
        first.signInFlow.entryFilled(7, SITE_A, ENTRY_A, "filled");
        await settle();
        expect(chrome.storage.session.set).toHaveBeenCalledWith({
            signInFlows: expect.objectContaining({ "7": expect.anything() })
        });

        vi.resetModules();
        const second = await import("../background/signInFlow");
        expect(second.signInFlow.flowFor(7)).toBeUndefined();
        await second.signInFlow.restore();
        expect(second.signInFlow.flowFor(7)?.entry?.uuid).toBe(ENTRY_A.uuid);
    });

    it("is a no-op when chrome.storage.session is unavailable", async () => {
        const storage = chrome.storage as any;
        const session = storage.session;
        storage.session = undefined;
        try {
            vi.resetModules();
            const mod = await import("../background/signInFlow");
            await expect(mod.signInFlow.restore()).resolves.toBeUndefined();
            mod.signInFlow.entryFilled(8, SITE_A, ENTRY_A, "filled");
            await settle();
            expect(mod.signInFlow.flowFor(8)).toBeDefined();
        } finally {
            storage.session = session;
        }
    });
});
