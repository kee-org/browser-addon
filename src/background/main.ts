import { isFirefox } from "webext-detect";
import { kee } from "./KF";
import { markStartupComplete } from "./startup";
import { commandManager } from "./commands";
import { KeeLog } from "../common/Logger";
import { KEE_VAULT_URL_PREFIXES } from "../common/vaultUrls";
import { configManager } from "../common/ConfigManager";
import { Action } from "../common/Action";
import type { AddonMessage } from "../common/AddonMessage";
import { configSyncManager } from "./ConfigSyncManager";
import { NetworkAuth } from "./NetworkAuth";
import { NETWORK_AUTH_PORT_NAME } from "../common/networkAuthMessages";
import { isInjectableTabUrl } from "./injectableTab";
import { pageStateOf } from "./pageState";
import { floatingPopup } from "./floatingPopupInstance";
import { getPasskeyManager, passkeyScripting } from "./passkeys/passkeyDeps";
import { ensurePasskeyScriptsRegistered } from "./passkeys/registerContentScripts";
import { signInFlow } from "./signInFlow";

// only on dev mode
if (import.meta.hot) {
    // @ts-expect-error for background HMR
    import("/@vite/client");
    // doesn't appear to work in MV3
    // load latest content script
    // import("./contentScriptHMR");
}


let resolveInitialised: (value?: boolean | PromiseLike<boolean>) => void;

// We can't do anything useful if we fail to initialise so just crash and let this Promise get GCd
const initialised: Promise<boolean> = new Promise((resolve, _) => {
    resolveInitialised = resolve;
});

let hasInitialised = false;
let initialising = false;

const userBusySeconds = 60 * 15;
const maxUpdateDelayMinutes = 60 * 8;

// window.KeePersistentLogger = new PersistentLogger();

const networkAuth = new NetworkAuth();

// Make sure user knows we're not ready yet
chrome.action.setBadgeText({ text: "OFF" });
chrome.action.setBadgeBackgroundColor({ color: "red" });
chrome.action.disable();

async function ensureStarted() {
    if (initialising || hasInitialised) {
        return;
    }
    try {
        initialising = true;
        await configManager.load();
        // Useful for interactive debugging:
        // window.KeePersistentLogger.init(configManager.current.logLevel >= 4);
        KeeLog.attachConfig(configManager.current);
        await configSyncManager.init();
        await showReleaseNotesAfterUpdate();
        await getPasskeyManager().restoreAfterRestart();
        await syncPasskeyScripts();
        // Before initialised resolves, so no page port is processed until restored flows are back.
        try {
            await signInFlow.restore();
        } catch (e) {
            KeeLog.warn("Could not restore sign-in flows", e);
        }
        resolveInitialised(await kee.init());
        hasInitialised = true;
        configManager.addChangeListener(() => {
            configSyncManager.updateToRemoteConfig(configManager.current);
            void syncPasskeyScripts();
        });
        chrome.action.enable();
        markStartupComplete();
    }
    finally {
        initialising = false;
    }
}

// Registers or removes the passkey content scripts to match the passkeysEnabled setting (13.1).
async function syncPasskeyScripts() {
    await ensurePasskeyScriptsRegistered(passkeyScripting(), chrome.storage.local, configManager.current.passkeysEnabled === true);
}

async function showReleaseNotesAfterUpdate() {
    // chrome.runtime.onInstalled is not reliably called after an update. E.g.
    // in Firefox after a browser restart. Hence we must track the recent update
    // using our async config store rather than rely on the runtime event being fired.
    // Also a now-fixed Chrome issue - https://issues.chromium.org/issues/41116832
    // Maybe original Firefox bug upon restart has been fixed by now but in any case
    // there are other ongoing issues that require us to track this information
    // ourselves including:
    // https://github.com/w3c/webextensions/issues/353
    // https://bugzilla.mozilla.org/show_bug.cgi?id=1700797
    // Also seems Chrome fails if it is also recovering from a crashed browser
    // as part of the initial install operation (may only be possible in development)
    if (configManager.current.mustShowReleaseNotesAtStartup) {
        const tab = await chrome.tabs.create({
            url: "/dist/release-notes/update-notes.html",
            active: true
        });
        chrome.windows.update(tab.windowId, { focused: true, drawAttention: true });
        configManager.setASAP({ mustShowReleaseNotesAtStartup: false });
    }
}

function onTabActivated(tabId) {
    updateForegroundTab(tabId);

    if (kee) {
        // May not have set up kee yet
        commandManager.setupContextMenuItems();
    }
}

// The floating popup (see floatingPopup.ts) is a Kee window that acts on a page; it is never the
// page the user is working on, so it must not become the foreground tab.
function updateForegroundTab(tabId: number) {
    if (kee && kee.foregroundTabId !== tabId) {
        // May not have set up kee yet
        kee.foregroundTabId = tabId;
        // The badge shows the number of entries matched in the foreground tab, and the icon
        // whether that tab has a save offer.
        kee.configureBrowserActionIcon();
        const ports = kee.tabStates.get(tabId)?.framePorts;
        if (ports) {
            // May not have set up port yet
            if (KeeLog && KeeLog.debug) KeeLog.debug("kee activated on tab: " + tabId);

            ports.forEach((port, frameIndex) => {
                try {
                    port.postMessage({
                        isForegroundTab: true,
                        action: Action.DetectForms,
                        resetState: pageStateOf(kee.store.state)
                    } as AddonMessage);
                } catch (e) {
                    if (KeeLog && KeeLog.warn) KeeLog.warn(`Failed to post a message to a foreground tab port (tab ${tabId}, frame ${frameIndex}). Will remove the port now. Reason: ${e?.message ?? e}`);
                    ports.delete(frameIndex);
                }
            });
        }
    }
}

//TODO: Below seems likely still required. need to check if friefox has changed behaviour in mv3 mode too.
// Some browsers (e.g. Firefox) automatically inject content scripts on install/update
// but others don't (e.g. Chrome). To ensure every existing tab has exactly one
// instance of this content script running in it, we programmatically inject the script.
if (!isFirefox()) {
    chrome.runtime.onInstalled.addListener(() => {
        chrome.runtime.getManifest().content_scripts?.forEach(async script => {
            const allFrames = script.all_frames;
            const url = script.matches;

            // We have to define the list of expected Vault URLs here as well as in
            // the manifest because there is no API available to automatically handle
            // the manifest globs and it's not worth bundling a generic parser for
            // just this one use case.
            const vaultURLs = KEE_VAULT_URL_PREFIXES;

            // Injection into a single restricted or already-closed tab can fail. That must not
            // reject the whole batch or log an error on every extension update, so each
            // operation is caught separately and logged at debug level only.
            const logInjectionFailure = (e: Error) => {
                KeeLog.debug("Skipped content script injection into a tab: " + (e?.message ?? e));
            };

            const loadOperations: Promise<unknown>[] = [];
            const loadContentScripts = (tab: chrome.tabs.Tab) => {
                // Restricted pages (chrome://, about:, the web stores and so on) cannot be
                // injected into, so skip them before attempting anything.
                if (!isInjectableTabUrl(tab.url)) return;
                if (script.exclude_globs && script.exclude_globs.length > 0) {
                    if (vaultURLs.some(excludedURL => tab.url.startsWith(excludedURL))) return;
                }
                if (script.include_globs && script.include_globs.length > 0) {
                    if (!vaultURLs.some(includedURL => tab.url.startsWith(includedURL))) return;
                }
                if (script?.js?.length > 0) {
                    loadOperations.push(chrome.scripting.executeScript({
                        target: { tabId: tab.id, allFrames },
                        files: script.js
                    }).catch(logInjectionFailure));
                }
                if (script?.css?.length > 0) {
                    loadOperations.push(chrome.scripting.insertCSS({
                        target: { tabId: tab.id, allFrames },
                        files: script.css
                    }).catch(logInjectionFailure));
                }
            };
            try {
                const tabs = await chrome.tabs.query({ url });
                tabs.forEach(loadContentScripts);
                await Promise.all(loadOperations);
            } catch (e) {
                if (!(e.message as string).endsWith(" is showing error page")) {
                    if (KeeLog && KeeLog.error) KeeLog.error(e.message);
                    else console.error(e);
                }
            }
        });
    });
}

chrome.runtime.onInstalled.addListener(async function (details) {
    if (details.reason === "install") {
        chrome.tabs.create({
            url: "/dist/install-notes/index.html"
        });
    }
});

if (kee) kee.setForegroundTab = updateForegroundTab;

// The browser can report the new window's focus or its tab's activation before windows.create has
// resolved, so the floating popup is not yet known by id. The opening guard (floatingPopup.ts) is the
// main defence; its page URL (where the browser reports it) is a backstop.
function isPopupPageTab(tab: chrome.tabs.Tab | undefined) {
    const url = tab?.url || tab?.pendingUrl;
    return !!url && url.startsWith(chrome.runtime.getURL("/dist/popup/index.html"));
}

chrome.windows.onFocusChanged.addListener(async function (windowId) {
    if (KeeLog && KeeLog.debug) KeeLog.debug("Focus changed for id: " + windowId);
    void floatingPopup.onFocusChanged(windowId);
    if (floatingPopup.isFloatingPopupWindow(windowId)) return;
    // While a floating popup is being opened its new window's events can arrive before its id is known
    if (floatingPopup.shouldIgnoreWhileOpening(windowId)) return;
    if (windowId !== chrome.windows.WINDOW_ID_NONE) {
        const tabs = await chrome.tabs.query({
            active: true,
            windowId: windowId
        });
        if (tabs[0] && tabs[0].id != null && !isPopupPageTab(tabs[0]) && !floatingPopup.isFloatingPopupTab(tabs[0].id)) {
            onTabActivated(tabs[0].id);
        }
    }
});

chrome.tabs.onActivated.addListener(async event => {
    if (KeeLog && KeeLog.debug) KeeLog.debug("Tab activated with id: " + event.tabId);
    if (floatingPopup.isFloatingPopupTab(event.tabId) || floatingPopup.isFloatingPopupWindow(event.windowId)) return;
    if (floatingPopup.shouldIgnoreWhileOpening(event.windowId)) return;
    try {
        if (isPopupPageTab(await chrome.tabs.get(event.tabId))) return;
    } catch {
        // The tab has already gone
    }
    onTabActivated(event.tabId);
});

chrome.runtime.onUpdateAvailable.addListener(async () => {
    await configManager.setASAP({ mustShowReleaseNotesAtStartup: true });
    if ((await chrome.idle.queryState(userBusySeconds)) === "idle") {
        chrome.runtime.reload();
    } else {
        // restart at least by maxUpdateDelayMinutes. Shorter durations are
        // likely, triggered by the idle state changing to not "active".
        await chrome.alarms.create("updateAvailableIdleMaximum", { delayInMinutes: maxUpdateDelayMinutes });
    }
});

chrome.alarms.onAlarm.addListener(alarm => {
    switch (alarm.name) {
        case "updateAvailableIdleMaximum":
            // Only reload if we have not already by inferring if release notes have been shown yet
            if (configManager.current.mustShowReleaseNotesAtStartup) {
                chrome.runtime.reload();
            }
            break;

        case "ensureActive":
            ensureStarted();
            getPasskeyManager().sweep();
            break;
    }
});

// Closes the passkey consent window's request when the user closes the window (SI-8).
chrome.windows.onRemoved.addListener(windowId => getPasskeyManager().onWindowRemoved(windowId));

// The floating popup closes with its window, its page's tab, and when the user moves elsewhere
chrome.windows.onRemoved.addListener(windowId => void floatingPopup.onWindowRemoved(windowId));
chrome.tabs.onRemoved.addListener(tabId => void floatingPopup.onTabRemoved(tabId));

chrome.tabs.onRemoved.addListener(tabId => signInFlow.tabClosed(tabId));

// A frame's matched entries belong to the document it showed. The next document reports its
// own once it has matched (pages that Kee can't run in never do), so the old ones are dropped
// now. History API navigations keep the document and don't fire this event.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    const frames = kee?.tabStates?.get(tabId)?.frames;
    if (!frames) return;
    frames.forEach((frame, id) => {
        // A top-level navigation replaces every frame in the tab
        if (frameId === 0 || id === frameId) frame.entries = [];
    });
    if (tabId === kee.foregroundTabId) kee.scheduleBrowserActionUpdate();
});

chrome.idle.setDetectionInterval(userBusySeconds);
chrome.idle.onStateChanged.addListener(status => {
    if (status !== "active" && configManager.current.mustShowReleaseNotesAtStartup) {
        chrome.runtime.reload();
    }
});

// We need to regularly poll an external application to enable our primary functionality,
// as well as needing to consider every page load and some page requests from all websites,
// tabs and windows. Restarting the service worker thus comes at a much higher cost to the
// user than just keeping it running at all times. This timer thus allows us to keep
// things working at the lowest cost to users.
const keepAlive = () => setInterval(chrome.runtime.getPlatformInfo, 22500);
chrome.runtime.onStartup.addListener(keepAlive);
keepAlive();

// This alarm lets us restart our regular polling (for KeePassRPC presence) and avoid
// unnecessary user delays during page loads, etc. by ensuring that we are reactivated
// shortly after any unexpected crashes, operating system standby/resume events, etc.
chrome.alarms.create("ensureActive", { periodInMinutes: 0.5 });

chrome.runtime.onConnect.addListener(async port => {
    // We can defer the initial response to the port until we have finished initialising.
    // It shouldn't take long but there is a theoretical risk of a rapidly (presumably
    // automatically) created and destroyed frame having gone away before we run the
    // connection startup process. Don't think that will cause any serious problems but
    // may lead to some noisy warnings so maybe one day we can add some extra defence here.
    await initialised;
    if (port.name === NETWORK_AUTH_PORT_NAME) {
        networkAuth.onDialogPort(port);
        return;
    }
    kee.onPortConnected(port);
});

// With MV3 we must always listen to httpauth requests and decide whether to handle them
// based on whether we have already initialised the pinia store, got connected to KPRPC, have open DBs, etc.
// @types/chrome models neither Firefox's Promise-returning "blocking" listeners nor the
// void-returning "asyncBlocking" callback form, hence the listener type assertions below.
type OnAuthRequiredListener = Parameters<typeof chrome.webRequest.onAuthRequired.addListener>[0];
if (isFirefox()) {
    chrome.webRequest.onAuthRequired.addListener(
        (async (requestDetails: chrome.webRequest.OnAuthRequiredDetails): Promise<chrome.webRequest.BlockingResponse> => {
            if (KeeLog?.debug) KeeLog.debug("onAuthRequired request started");
            // We may crash at startup / session restore if we're not initialised yet
            await Promise.race([initialised, new Promise(resolve => self.setTimeout(resolve, 20000))]);
            if (KeeLog?.debug) KeeLog.debug("onAuthRequired request ongoing");
            const result = await networkAuth.provideCredentialsAsync(requestDetails);
            return result;
        }) as unknown as OnAuthRequiredListener,
        { urls: ["<all_urls>"] },
        ["blocking"]
    );
} else {
    chrome.webRequest.onAuthRequired.addListener(
        ((requestDetails: chrome.webRequest.OnAuthRequiredDetails, callback: (response: chrome.webRequest.BlockingResponse) => void) => {
            if (KeeLog?.debug) KeeLog.debug("onAuthRequired request started");
            Promise.race([
                initialised,
                new Promise(resolve => self.setTimeout(resolve, 20000))
            ])
            .then(() => {
                if (KeeLog?.debug) KeeLog.debug("onAuthRequired request ongoing");
                networkAuth.provideCredentialsAsyncBlockingCallback(requestDetails, callback);
            });
        }) as OnAuthRequiredListener,
        { urls: ["<all_urls>"] },
        ["asyncBlocking"]
    );
}

// This can be used instead once Chrome either supports Promises in "blocking" mode
// or, more likely, a new flag, which then Firefox would have to support too but we
// could still just use a conditional in the mean time to keep compatibility with a
// wider range of Firefox versions.
// https://github.com/w3c/webextensions/issues/490
// https://issues.chromium.org/issues/41483002
// chrome.webRequest.onAuthRequired.addListener(
//     async (requestDetails): Promise<chrome.webRequest.BlockingResponse> => {
//         if (KeeLog?.debug) KeeLog.debug("onAuthRequired request started");
//         // We may crash at startup / session restore if we're not initialised yet
//         await Promise.race([initialised, new Promise(resolve => self.setTimeout(resolve, 20000))]);
//         if (KeeLog?.debug) KeeLog.debug("onAuthRequired request ongoing");
//         const result = await networkAuth.provideCredentialsAsync(requestDetails);
//         return result;
//     },
//     { urls: ["<all_urls>"] },
//     [isFirefox() ? "blocking" : "asyncBlockingPromise"]
// );

(async () => {
    await ensureStarted();
})();
