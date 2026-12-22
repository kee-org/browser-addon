// F5: the popup's RemovePasskey message is handled on the toolbar popup's port only, and the answer goes back on
// that port. Page ports (and the Kee Vault page's port) never remove a passkey, and an entry handed to a page
// carries no passkey summary.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameState } from "../common/FrameState";
import { configManager } from "../common/ConfigManager";
import { Entry, type EntryPasskey } from "../common/model/Entry";
import { Action } from "../common/Action";
import { signInFlow } from "../background/signInFlow";

const { fakeKee, removeForPopup } = vi.hoisted(() => ({
    fakeKee: {
        tabStates: new Map<number, any>(),
        framePorts: new Map<number, any>(),
        findLogins: null as any,
        foregroundTabId: 1,
        // The toolbar popup works on the foreground tab (see Kee.popupTargetTabId)
        popupTargetTabId: (): number => fakeKee.foregroundTabId,
        persistentTabStates: new Map<number, any>(),
        store: {
            state: {
                KeePassDatabases: [{ fileName: "a.kdbx" }],
                connected: true,
                entryUpdateStartedAtTimestamp: 0
            }
        },
        configureBrowserActionIcon: null as any,
        scheduleBrowserActionUpdate: null as any,
        browserPopupPort: null as any
    },
    removeForPopup: vi.fn()
}));

vi.mock("../background/KF", () => ({ kee: fakeKee }));
vi.mock("../background/passkeys/passkeyDeps", () => ({ removePasskeyForPopup: removeForPopup }));

import { browserPopupMessageHandler, pageMessageHandler } from "../background/messageHandlers";

const SECRET_CREDENTIAL = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const COMMAND = { entryUuid: "ZW50cnktMDAx", dbFileName: "a.kdbx", credentialId: SECRET_CREDENTIAL, mode: "passkey" as const };
const PASSKEY: EntryPasskey = { rpId: "github.com", userName: "alice@example.test", credentialId: SECRET_CREDENTIAL, siteUnknown: false };

function port(frameId: number, url: string) {
    return {
        sender: { tab: { id: 1 }, frameId, url },
        postMessage: vi.fn()
    };
}

function entryWithPasskey(uuid: string): Entry {
    return new Entry({
        uuid,
        title: "Login " + uuid,
        URLs: ["https://login.example.com/"],
        database: { fileName: "a.kdbx" } as any,
        passkey: { ...PASSKEY }
    } as Partial<Entry>);
}

let savedConfig: any;

beforeEach(() => {
    removeForPopup.mockReset();
    signInFlow.clearAll();
    savedConfig = configManager.current;
    configManager.current = { ...savedConfig, rememberSignInFlow: false } as any;
    fakeKee.findLogins = vi.fn(async () => []);
    fakeKee.configureBrowserActionIcon = vi.fn();
    fakeKee.scheduleBrowserActionUpdate = vi.fn();
    fakeKee.persistentTabStates = new Map();
    fakeKee.tabStates = new Map([
        [1, { frames: new Map([[0, new FrameState()]]), framePorts: new Map() }]
    ]);
});

afterEach(() => {
    configManager.current = savedConfig;
});

describe("RemovePasskey on the toolbar popup's port", () => {
    it("passes the request on and answers on the same port", async () => {
        removeForPopup.mockResolvedValue({ ok: true });
        const popup = port(0, "chrome-extension://kee/dist/popup/index.html");
        await browserPopupMessageHandler.call(popup as any, { action: Action.RemovePasskey, removePasskey: COMMAND } as any);
        expect(removeForPopup).toHaveBeenCalledWith(COMMAND);
        expect(popup.postMessage).toHaveBeenCalledTimes(1);
        expect(popup.postMessage.mock.calls[0][0]).toEqual({
            action: Action.RemovePasskeyResult,
            removePasskeyResult: { ok: true }
        });
    });

    it("answers a failure with its code", async () => {
        removeForPopup.mockResolvedValue({ ok: false, code: "PASSKEY_DB_LOCKED" });
        const popup = port(0, "chrome-extension://kee/dist/popup/index.html");
        await browserPopupMessageHandler.call(popup as any, { action: Action.RemovePasskey, removePasskey: COMMAND } as any);
        expect(popup.postMessage.mock.calls[0][0].removePasskeyResult).toEqual({ ok: false, code: "PASSKEY_DB_LOCKED" });
    });

    it("passes a malformed request on unchanged, for the background to refuse", async () => {
        removeForPopup.mockResolvedValue({ ok: false, code: "PASSKEY_INVALID_ARGUMENT" });
        const popup = port(0, "chrome-extension://kee/dist/popup/index.html");
        await browserPopupMessageHandler.call(popup as any, { action: Action.RemovePasskey } as any);
        expect(removeForPopup).toHaveBeenCalledWith(undefined);
    });
});

describe("RemovePasskey is refused on every other port", () => {
    it("the page handler never removes a passkey and never answers with a removal result", async () => {
        const page = port(0, "https://login.example.com/");
        await pageMessageHandler.call(page as any, { action: Action.RemovePasskey, removePasskey: COMMAND } as any);
        expect(removeForPopup).not.toHaveBeenCalled();
        expect(page.postMessage).not.toHaveBeenCalled();
    });

    it("the page's findMatches answer carries no passkey summary and no credential id", async () => {
        fakeKee.findLogins = vi.fn(async () => [entryWithPasskey("e1")]);
        const page = port(0, "https://login.example.com/");
        await pageMessageHandler.call(page as any, { findMatches: { uri: page.sender.url } } as any);
        const reply = page.postMessage.mock.calls.at(-1)[0];
        expect(reply.findMatchesResult).toHaveLength(1);
        expect(reply.findMatchesResult[0].title).toBe("Login e1");
        expect(reply.findMatchesResult[0]).not.toHaveProperty("passkey");
        expect(JSON.stringify(reply)).not.toContain(SECRET_CREDENTIAL);
        expect(JSON.stringify(reply)).not.toContain("alice@example.test");
    });

    it("the popup still gets the passkey in its own details lookup", async () => {
        fakeKee.findLogins = vi.fn(async () => [entryWithPasskey("e1")]);
        const popup = port(0, "chrome-extension://kee/dist/popup/index.html");
        popup.postMessage = vi.fn();
        fakeKee.browserPopupPort = popup;
        await browserPopupMessageHandler.call(popup as any, { findMatches: { uuid: "e1", DBfilename: "a.kdbx" } } as any);
        const reply = popup.postMessage.mock.calls.at(-1)[0];
        expect(reply.findMatchesResult[0].passkey).toEqual(PASSKEY);
    });
});
