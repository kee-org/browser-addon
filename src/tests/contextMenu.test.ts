import { describe, it, expect, vi } from "vitest";
import { createCoalescingRunner } from "../background/contextMenuScheduler";
import {
    buildContextMenu,
    matchedLoginMenuId,
    menuSignature,
    parseMatchedLoginMenuId,
    checkMenuFillTarget
} from "../background/contextMenuItems";

function manualTimers() {
    let fn: (() => void) | null = null;
    return {
        setTimer: (f: () => void) => {
            fn = f;
            return 1;
        },
        clearTimer: () => {
            fn = null;
        },
        fire: () => {
            const f = fn;
            fn = null;
            f?.();
        },
        pending: () => fn !== null
    };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("createCoalescingRunner", () => {
    it("batches a burst of requests into one run", async () => {
        const t = manualTimers();
        const work = vi.fn(async () => undefined);
        const runner = createCoalescingRunner(work, t);
        runner.request();
        runner.request();
        runner.request();
        expect(work).not.toHaveBeenCalled();
        t.fire();
        await flush();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("runs exactly one more time for requests made during a run", async () => {
        const t = manualTimers();
        let release: () => void;
        const work = vi.fn(() => new Promise<void>(r => (release = r)));
        const runner = createCoalescingRunner(work, t);
        runner.request();
        t.fire();
        expect(work).toHaveBeenCalledTimes(1);
        runner.request();
        runner.request();
        expect(t.pending()).toBe(false);
        release();
        await flush();
        expect(work).toHaveBeenCalledTimes(2);
        release();
        await flush();
        expect(work).toHaveBeenCalledTimes(2);
    });

    it("keeps going after a failed run and runNow skips the debounce", async () => {
        const t = manualTimers();
        const onError = vi.fn();
        const work = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(undefined);
        const runner = createCoalescingRunner(work, { ...t, onError });
        await runner.runNow();
        expect(onError).toHaveBeenCalledTimes(1);
        runner.request();
        await runner.runNow();
        expect(t.pending()).toBe(false);
        expect(work).toHaveBeenCalledTimes(2);
    });
});

describe("matched login menu ids", () => {
    it("round trips and rejects other ids", () => {
        expect(matchedLoginMenuId(3, 12)).toBe("matchedLogin-3-12");
        expect(parseMatchedLoginMenuId("matchedLogin-3-12")).toEqual({ frameId: 3, entryIndex: 12 });
        expect(parseMatchedLoginMenuId("matchedLogin-2")).toBeNull();
        expect(parseMatchedLoginMenuId("separator1")).toBeNull();
    });
});

describe("buildContextMenu", () => {
    const deps = () => {
        const create = vi.fn();
        return {
            create,
            removeAll: vi.fn(async () => undefined),
            contexts: ["page"],
            detectFormsId: "detect-forms",
            generatePasswordId: "generate-password",
            detectFormsTitle: "d",
            generatePasswordTitle: "g"
        };
    };

    it("gives unique ids to entries in different frames and still creates the other items", async () => {
        const d = deps();
        await buildContextMenu(
            {
                tabId: 1,
                connected: true,
                databaseActive: true,
                frames: [
                    { frameId: 0, entries: [{ title: "a", entryIndex: 0 }, { title: "b", entryIndex: 1 }] },
                    { frameId: 5, entries: [{ title: "c", entryIndex: 0 }] }
                ]
            },
            d
        );
        const ids = d.create.mock.calls.map(c => c[0].id);
        expect(ids).toEqual([
            "matchedLogin-0-0",
            "matchedLogin-0-1",
            "matchedLogin-5-0",
            "separator1",
            "detect-forms",
            "generate-password"
        ]);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("names each item by the entry's index in the page's list, not its position in the sorted list", async () => {
        const d = deps();
        await buildContextMenu(
            {
                tabId: 1,
                connected: true,
                databaseActive: true,
                frames: [
                    {
                        frameId: 0,
                        entries: [
                            { title: "best match", entryIndex: 2 },
                            { title: "second", entryIndex: 0 },
                            { title: "no index" },
                            { title: "third", entryIndex: 1 }
                        ]
                    }
                ]
            },
            d
        );
        const items = d.create.mock.calls.map(c => c[0]).filter(p => p.id.startsWith("matchedLogin-"));
        // Shown in the sorted order, each naming its own entry; one without an index is left out
        expect(items.map(p => [p.title, p.id])).toEqual([
            ["best match", "matchedLogin-0-2"],
            ["second", "matchedLogin-0-0"],
            ["third", "matchedLogin-0-1"]
        ]);
    });

    it("carries on when one item cannot be created", async () => {
        const d = deps();
        d.create.mockImplementationOnce(() => {
            throw new Error("duplicate id");
        });
        await buildContextMenu(
            { tabId: 1, connected: true, databaseActive: false, frames: [{ frameId: 0, entries: [{ title: "a", entryIndex: 0 }] }] },
            d
        );
        const ids = d.create.mock.calls.map(c => c[0].id);
        expect(ids).toEqual(["matchedLogin-0-0", "separator1", "generate-password"]);
    });
});

describe("menuSignature", () => {
    it("changes with tab and entries", () => {
        const f = [{ frameId: 0, entries: [{ title: "a", uuid: "u1" }] }];
        expect(menuSignature(1, f)).toBe(menuSignature(1, f));
        expect(menuSignature(2, f)).not.toBe(menuSignature(1, f));
        expect(menuSignature(1, [{ frameId: 0, entries: [{ title: "a", uuid: "u2" }] }])).not.toBe(menuSignature(1, f));
        expect(menuSignature(1, [])).toBe(menuSignature(1, [{ frameId: 0, entries: [] }]));
    });
});

describe("checkMenuFillTarget", () => {
    const page = { name: "page port" };
    const built = { tabId: 4, pagePorts: new Map<number, object>([[0, page]]) };

    it("allows a click on the tab and page the menu was built for", () => {
        expect(checkMenuFillTarget(built, 4, 0, page)).toEqual({ ok: true });
    });
    it("refuses a menu built for another tab, a frame it has no entries for, or a page that has changed", () => {
        expect(checkMenuFillTarget(built, 5, 0, page).ok).toBe(false);
        expect(checkMenuFillTarget(built, undefined, 0, page).ok).toBe(false);
        expect(checkMenuFillTarget(built, 4, 3, page).ok).toBe(false);
        expect(checkMenuFillTarget(built, 4, 0, { name: "new page port" }).ok).toBe(false);
        expect(checkMenuFillTarget(built, 4, 0, undefined).ok).toBe(false);
        expect(checkMenuFillTarget(null, 4, 0, page).ok).toBe(false);
    });
});
