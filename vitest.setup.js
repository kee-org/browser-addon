// Global setup for Vitest (see the `test` block in vite.config.ts).
//
// Installs a minimal but structurally realistic `chrome` (WebExtension) global before any test
// module is imported. Modules such as ConfigManager touch `chrome.storage.onChanged` and
// `chrome.storage.local` at import/construction time, so the stub must exist here rather than
// inside individual tests. Tests that need specific behaviour should override the relevant
// method with `vi.spyOn` / `mockResolvedValueOnce` (and vi.restoreAllMocks/resetModules as
// needed), or re-import the module under test after `vi.resetModules()`.
//
// This is a stub, not a fake browser: nothing is persisted between calls, events never fire
// unless a test triggers them itself, and ports are inert. Only extend it when a test needs it.
import { vi } from "vitest";

const makeEvent = () => ({
    addListener: vi.fn(),
    removeListener: vi.fn(),
    hasListener: vi.fn(() => false),
    hasListeners: vi.fn(() => false)
});

const makePort = (name = "") => {
    const port = {
        name,
        sender: undefined,
        postMessage: vi.fn(),
        disconnect: vi.fn(),
        onMessage: makeEvent(),
        onDisconnect: makeEvent()
    };
    return port;
};

const makeStorageArea = () => ({
    get: vi.fn(async () => ({})),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    getBytesInUse: vi.fn(async () => 0)
});

globalThis.chrome = {
    // commands.ts registers these listeners when it is imported (messageHandlers imports it)
    commands: { onCommand: { addListener: vi.fn() } },
    contextMenus: { onClicked: { addListener: vi.fn() } },
    runtime: {
        id: "test",
        getURL: vi.fn(path => `chrome-extension://test/${path.replace(/^\//, "")}`),
        getManifest: vi.fn(() => ({ version: "0.0.0-test", manifest_version: 3 })),
        sendMessage: vi.fn(async () => undefined),
        connect: vi.fn(({ name } = { name: "" }) => makePort(name)),
        onMessage: makeEvent(),
        onConnect: makeEvent(),
        onInstalled: makeEvent(),
        onStartup: makeEvent()
    },
    storage: {
        local: makeStorageArea(),
        sync: makeStorageArea(),
        session: makeStorageArea(),
        onChanged: makeEvent()
    },
    i18n: {
        // $STR falls back to the key anyway, so returning the key keeps assertions readable.
        getMessage: k => k,
        getUILanguage: vi.fn(() => "en-US")
    }
};

// jsdom has no Element.checkVisibility, and Kee's supported browsers all have it. Treat every element
// as passing that check unless a test overrides it on the element (see tests/visibility.test.ts).
if (typeof Element !== "undefined" && typeof Element.prototype.checkVisibility !== "function") {
    Element.prototype.checkVisibility = () => true;
}
