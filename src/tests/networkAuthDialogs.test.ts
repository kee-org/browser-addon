import { beforeEach, describe, expect, it, vi } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";

const entryFor = (host: string) =>
    new Entry({
        uuid: host,
        title: host,
        URLs: ["https://" + host + "/"],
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

let messageListeners: ((request: any, sender: any) => void)[];
let nextWindowId: number;
let dialogTokens: Map<number, string>;
const sentToTab: { tabId: number; msg: any }[] = [];

beforeEach(() => {
    messageListeners = [];
    nextWindowId = 101;
    dialogTokens = new Map();
    sentToTab.length = 0;
    configManager.current = {
        ...(configManager.current ?? {}),
        autoSubmitNetworkAuthWithSingleMatch: true,
        expiredEntriesMode: "remind"
    } as any;
    (chrome.runtime.onMessage.addListener as any).mockImplementation((l: any) => messageListeners.push(l));
    (chrome.runtime.onMessage.removeListener as any).mockImplementation((l: any) => {
        messageListeners = messageListeners.filter(x => x !== l);
    });
    (globalThis.chrome as any).windows = {
        create: vi.fn(async (createData: any) => {
            const id = nextWindowId++;
            dialogTokens.set(id, new URL(createData.url, "https://extension.invalid").searchParams.get("token"));
            return { id, tabs: [{ id: id * 10 }] };
        }),
        onRemoved: { addListener: vi.fn(), removeListener: vi.fn() }
    };
    (globalThis.chrome as any).tabs = {
        ...(globalThis.chrome as any).tabs,
        sendMessage: vi.fn((tabId: number, msg: any) => sentToTab.push({ tabId, msg }))
    };
});

const flush = () => new Promise(r => setTimeout(r, 0));

// Delivers a message to every registered extension listener, as the browser would
const send = (request: any, windowId: number) =>
    [...messageListeners].forEach(l => l(request, { tab: { id: windowId * 10, windowId } }));

// Records whether a pending network auth request has been answered, and with what
const track = (p: Promise<any>) => {
    const state: { done: boolean; value: any } = { done: false, value: undefined };
    p.then(v => {
        state.done = true;
        state.value = v;
    });
    return state;
};

const tokenOf = (windowId: number) => dialogTokens.get(windowId);

const top = { requestId: "r1", url: "https://router.example/", realm: "Router", frameId: 0, type: "main_frame", tabId: 1 };
const embedded = { requestId: "r2", url: "https://tracker.other.test/pixel", realm: "Ads", frameId: 0, type: "image", tabId: 1, initiator: "https://router.example" };

// Opens two challenges so that two dialogs are pending at once. Returns the window ids and states.
const openTwoChallenges = async () => {
    const first = track(new NetworkAuth().provideCredentialsAsync(top));
    await flush();
    const second = track(new NetworkAuth().provideCredentialsAsync(embedded));
    await flush();
    return { first, second, firstWindow: 101, secondWindow: 102 };
};

describe("NetworkAuth dialogs", () => {
    it("opens each dialog with its own unguessable token in the window URL", async () => {
        await openTwoChallenges();
        const t1 = tokenOf(101);
        const t2 = tokenOf(102);
        expect(t1).toMatch(/^[0-9a-f]{32}$/);
        expect(t2).toMatch(/^[0-9a-f]{32}$/);
        expect(t1).not.toBe(t2);
    });

    it("approving the first dialog resolves only the first request with its chosen entry", async () => {
        const { first, second, firstWindow } = await openTwoChallenges();

        send({ action: "NetworkAuth_ok", selectedEntryIndex: 1, token: tokenOf(firstWindow) }, firstWindow);
        await flush();

        expect(first.done).toBe(true);
        expect(first.value).toEqual({
            authCredentials: { username: "user@second.router.example", password: "pw-second.router.example" }
        });
        expect(second.done).toBe(false);
    });

    it("sends the entry list of a dialog's own request only", async () => {
        const { firstWindow } = await openTwoChallenges();

        send({ action: "NetworkAuth_load", token: tokenOf(firstWindow) }, firstWindow);
        await flush();

        expect(sentToTab).toHaveLength(1);
        expect(sentToTab[0].tabId).toBe(firstWindow * 10);
        const msg = sentToTab[0].msg;
        expect(msg.action).toBe("NetworkAuth_matchedEntries");
        expect(msg.url).toBe("https://router.example/");
        expect(msg.realm).toBe("Router");
        expect(msg.entries.map((e: Entry) => e.uuid).sort()).toEqual(["router.example", "second.router.example"]);
    });

    it("ignores a message whose token is wrong", async () => {
        const { first, second, firstWindow, secondWindow } = await openTwoChallenges();

        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0, token: "deadbeef" }, firstWindow);
        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0, token: tokenOf(secondWindow) }, firstWindow);
        await flush();

        expect(first.done).toBe(false);
        expect(second.done).toBe(false);
    });

    it("ignores a message that carries no token", async () => {
        const { first, firstWindow } = await openTwoChallenges();

        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0 }, firstWindow);
        send({ action: "NetworkAuth_load" }, firstWindow);
        await flush();

        expect(first.done).toBe(false);
        expect(sentToTab).toHaveLength(0);
    });

    it("ignores a message with the right token that comes from a different window", async () => {
        const { first, second, firstWindow, secondWindow } = await openTwoChallenges();

        // The token belongs to the first dialog but the message arrives from the second window
        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0, token: tokenOf(firstWindow) }, secondWindow);
        send({ action: "NetworkAuth_load", token: tokenOf(firstWindow) }, secondWindow);
        await flush();

        expect(first.done).toBe(false);
        expect(second.done).toBe(false);
        expect(sentToTab).toHaveLength(0);
    });

    it("ignores selections that are out of range, negative, non-integer or not numbers", async () => {
        const { first, firstWindow } = await openTwoChallenges();
        const token = tokenOf(firstWindow);
        const invalid = [2, 5, -1, 0.5, 1.5, NaN, Infinity, "1", null, undefined];

        for (const selectedEntryIndex of invalid) {
            send({ action: "NetworkAuth_ok", selectedEntryIndex, token }, firstWindow);
        }
        await flush();
        expect(first.done).toBe(false);

        // A valid selection afterwards still works, so the request was not closed by the bad ones
        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0, token }, firstWindow);
        await flush();
        expect(first.done).toBe(true);
        expect(first.value.authCredentials.username).toBe("user@router.example");
    });

    it("handles a dialog message that arrives before chrome.windows.create resolves", async () => {
        let resolveCreate: (w: any) => void;
        let createdUrl: string;
        (globalThis.chrome as any).windows.create = vi.fn((createData: any) => {
            createdUrl = createData.url;
            return new Promise(r => {
                resolveCreate = r;
            });
        });

        const first = track(new NetworkAuth().provideCredentialsAsync(top));
        await flush();
        const token = new URL(createdUrl, "https://extension.invalid").searchParams.get("token");

        // The dialog answers before the window id is known to the background
        send({ action: "NetworkAuth_ok", selectedEntryIndex: 1, token }, 101);
        await flush();
        expect(first.done).toBe(false);

        resolveCreate({ id: 101, tabs: [{ id: 1010 }] });
        await new Promise(r => setTimeout(r, 60));

        expect(first.done).toBe(true);
        expect(first.value.authCredentials.username).toBe("user@second.router.example");
    });

    it("does nothing when a second selection arrives after the request was resolved", async () => {
        const { first, firstWindow } = await openTwoChallenges();
        const token = tokenOf(firstWindow);

        send({ action: "NetworkAuth_ok", selectedEntryIndex: 1, token }, firstWindow);
        await flush();
        const resolvedValue = first.value;

        send({ action: "NetworkAuth_ok", selectedEntryIndex: 0, token }, firstWindow);
        send({ action: "NetworkAuth_load", token }, firstWindow);
        await flush();

        expect(first.value).toBe(resolvedValue);
        expect(first.value.authCredentials.username).toBe("user@second.router.example");
        expect(sentToTab).toHaveLength(0);
    });
});
