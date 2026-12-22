import { isFirefox } from "webext-detect";
import { PersistentTabState } from "./PersistentTabState";
import { jsonrpcClient } from "./jsonrpcClient";
import { NetworkAuth } from "./NetworkAuth";
import { NativeNotification } from "./NativeNotification";
import { commandManager } from "./commands";
import { fieldHints } from "./fieldHints";
import { signInFlow } from "./signInFlow";
import { pageMutationOf, pageStateOf } from "./pageState";
import { withoutPasskeySummaries } from "./passkeySummaries";
import {
    browserPopupMessageHandler,
    pageMessageHandler,
    vaultMessageHandler
} from "./messageHandlers";
import { TabState } from "../common/TabState";
import { Utils, utils } from "../common/utils";
import { SearcherAll } from "../common/SearcherAll";
import { configManager } from "../common/ConfigManager";
import { KeeLog } from "../common/Logger";
import type { AddonMessage } from "../common/AddonMessage";
import { FrameState } from "../common/FrameState";
import type { VaultMessage } from "../common/VaultMessage";
import { KeeNotification } from "../common/KeeNotification";
import { VaultProtocol } from "../common/VaultProtocol";
import { SessionType } from "../common/SessionType";
import { FeatureFlags } from "../common/FeatureFlags";
import { Action } from "../common/Action";
import { openPopupWithRetry } from "./popupOpener";
import { floatingPopup } from "./floatingPopupInstance";
import {
    FLOATING_POPUP_MATCHES_WIDTH,
    FLOATING_POPUP_WIDTH,
    shouldOpenFloatingPopupFirst,
    windowHasToolbar,
    type ScreenAnchor
} from "./floatingPopup";
import { getPasskeyManager } from "./passkeys/passkeyDeps";
import { sendPageOffer } from "./passkeys/pageOffer";
import { Database } from "../common/model/Database";
import { Entry } from "../common/model/Entry";
import { SaveEntryResult } from "../common/SaveEntryResult";
import BackgroundStore from "~/store/BackgroundStore";
import { Mutation } from "~/store/Mutation";
import { accountManager } from "./AccountManager";
import { KeeBrowserActionIconConfiguration } from "../common/KeeBrowserActionIconConfiguration";
import { siteRulesProfile } from "./passwordSiteRules";
import type { GeneratorSiteRules } from "../common/passwordRulesProfile";
import { contextTargets, type ContextTarget } from "./contextTarget";
import { generatorLaunches, GENERATOR_CONNECT_WAIT_MS, waitUntil } from "./generatorLaunch";
import { matchesLaunches } from "./matchesLaunch";
import type { PopupPortInfo } from "./popupTarget";
import { isStartupComplete, startupComplete } from "./startup";
import { BROWSER_ACTION_UPDATE_DELAY_MS, matchedEntriesBadgeText } from "./actionBadge";

// Order-insensitive comparison of the database file names.
function sameFileNames(a: { fileName: string }[], b: { fileName: string }[]): boolean {
    const namesA = new Set(a.map(db => db.fileName));
    const namesB = new Set(b.map(db => db.fileName));
    if (namesA.size !== namesB.size) return false;
    for (const name of namesA) {
        if (!namesB.has(name)) return false;
    }
    return true;
}

class Kee {
    tabStates: Map<number, TabState>;
    persistentTabStates: Map<number, PersistentTabState>;
    utils: Utils;
    search: SearcherAll;
    foregroundTabId: number;
    private browserActionUpdateTimer: ReturnType<typeof setTimeout>;
    currentSearchTermTimer: number;

    // Our link to the JSON-RPC objects required for communication with KeePass
    KeePassRPC: jsonrpcClient;

    _installerTabLoaded: boolean;

    processingCallback: boolean;
    pendingCallback: string;
    urlToOpenOnStartup: string;

    browserPopupPort: Partial<chrome.runtime.Port>;
    // What each connected popup page was given (see popupTarget.ts). Entries go when the port does.
    popupPorts = new WeakMap<object, PopupPortInfo>();
    vaultPort: Partial<chrome.runtime.Port>;
    onPortConnected: (p: chrome.runtime.Port) => void;

    networkAuth: NetworkAuth;
    store: BackgroundStore;

    private static instance: Kee;

    public static getInstance(): Kee {
        if (!Kee.instance) {
            Kee.instance = new Kee();
        }
        return Kee.instance;
    }

    private constructor() {
        this.store = new BackgroundStore((mutation: Mutation, excludedPort: chrome.runtime.Port) => {

            function tryPostMessage(port: Partial<chrome.runtime.Port>, mutationObj: any): boolean {
                try {
                    port.postMessage({ mutation: mutationObj } as AddonMessage);
                    return true;
                } catch (e) {
                    KeeLog.warn("Dead port found", e);
                    // Sometimes dead ports are left lying around by the browser (especially
                    // during upgrades, etc.). We can do nothing about this except try to
                    // tidy up our reference to it and must not let it cause a failure to post to any valid ports.
                    return false;
                }
            }
            //TODO:f: Find a way to more efficiently distribute Pinia Patch objects / Vue3 Proxy objects without this additional JSON mapping / manipulation
            const json = JSON.stringify(mutation);
            KeeLog.debug("New background mutation for distribution");
            const mutationObj = JSON.parse(json);

            // Page frames only get the allow-listed part of a mutation (or nothing at all)
            const pageMutation = pageMutationOf(mutation);
            const pageMutationObj = pageMutation ? JSON.parse(JSON.stringify(pageMutation)) : null;

            if (this.browserPopupPort !== excludedPort) tryPostMessage(this.browserPopupPort, mutationObj);
            // The Kee Vault page gets no passkey summaries (their credential ids are only for the popup).
            if (this.vaultPort !== excludedPort) tryPostMessage(this.vaultPort, withoutPasskeySummaries(mutationObj));

            const foregroundTabState = this.tabStates.get(this.foregroundTabId);
            if (foregroundTabState) {
                for (const [id, port] of foregroundTabState.framePorts) {
                    if (pageMutationObj && port !== excludedPort && !tryPostMessage(port, pageMutationObj)) {
                        foregroundTabState.framePorts.delete(id);
                    }
                }
            }
        });

        this.tabStates = new Map<number, TabState>();
        this.persistentTabStates = new Map<number, PersistentTabState>();

        this.foregroundTabId = -1;

        this.utils = utils;

        this.search = new SearcherAll(this.store.state, {
            version: 1,
            searchAllDatabases: configManager.current.searchAllOpenDBs
        });

        // eslint-disable-next-line @typescript-eslint/no-empty-function
        this.browserPopupPort = { postMessage: _msg => { } };
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        this.vaultPort = { postMessage: _msg => { } };
        this.onPortConnected = async function (p: chrome.runtime.Port) {
            if (KeeLog && KeeLog.debug) KeeLog.debug(p.name + " port connected");
            switch (p.name) {
                // Passkey ports never touch tab state, framePorts or initialState (SI-13).
                case "passkeyBridge":
                    getPasskeyManager().onBridgePort(p);
                    break;
                case "passkeyDialog":
                    getPasskeyManager().onDialogPort(p);
                    break;
                case "browserPopup": {
                    clearTimeout(this.currentSearchTermTimer);
                    // A floating popup proves which launch it belongs to with the one-time token in its
                    // URL. p.sender.url is set by the browser, so a web page cannot forge it, and only
                    // Kee's own pages count. A token that is used or unknown gives the toolbar popup's
                    // behaviour (the foreground tab).
                    const popupInfo: PopupPortInfo = {};
                    this.popupPorts.set(p, popupInfo);
                    if (p.sender?.id === chrome.runtime.id) {
                        const launch = floatingPopup.claimFromSenderUrl(p.sender?.url);
                        if (launch) popupInfo.floatingTabId = launch.tabId;
                    }
                    const popupTabId = popupInfo.floatingTabId ?? this.foregroundTabId;
                    p.onMessage.addListener(browserPopupMessageHandler.bind(p));
                    p.onDisconnect.addListener(() => {
                        this.browserPopupPort = {
                            // eslint-disable-next-line @typescript-eslint/no-empty-function
                            postMessage: _msg => { }
                        };
                        this.currentSearchTermTimer = self.setTimeout(() => {
                            this?.store?.updateCurrentSearchTerm(null);
                            this?.store?.updateSearchResults(null);
                        }, configManager.current.currentSearchTermTimeout * 1000);
                    });

                    let submittedData: any = null;
                    let loginsFound = false;

                    if (this.persistentTabStates.get(popupTabId)) {
                        this.persistentTabStates
                            .get(popupTabId)
                            .items.forEach(item => {
                                if (item.itemType === "submittedData") {
                                    submittedData = item.submittedData;
                                }
                            });
                    }

                    const matchedLogins: any = {};
                    if (this.tabStates.has(popupTabId)) {
                        const frames = this.tabStates.get(popupTabId).frames;
                        const matchedFrameID = this.frameIdWithMatchedLogins(frames);
                        if (matchedFrameID >= 0) {
                            loginsFound = true;
                            matchedLogins.entries = frames.get(matchedFrameID).entries;
                            matchedLogins.frameId = matchedFrameID;
                            matchedLogins.tabId = popupTabId;
                            popupInfo.given = this.givenFrame(popupTabId, matchedFrameID);
                        }
                    }

                    // Set when the popup was opened from a page field icon: show that frame's matches.
                    // A launch whose frame has no entries is dropped and the normal popup is shown.
                    let matchesLaunch = false;
                    const launch = matchesLaunches.consume(popupTabId);
                    if (launch) {
                        const launchFrame = this.tabStates.get(launch.tabId)?.frames.get(launch.frameId);
                        if (launchFrame?.entries?.length) {
                            loginsFound = true;
                            matchedLogins.entries = launchFrame.entries;
                            matchedLogins.frameId = launch.frameId;
                            matchedLogins.tabId = launch.tabId;
                            matchesLaunch = true;
                            popupInfo.given = this.givenFrame(launch.tabId, launch.frameId);
                        }
                    }

                    this.store.updateSubmittedData(submittedData);
                    this.store.updateLoginsFound(loginsFound);

                    // Set when the popup was opened to show the password generator. The page frame
                    // was asked about its field before the popup began to load, so this rarely waits.
                    let generatorLaunch = await generatorLaunches.consume();
                    // Opened by a click that woke a suspended background: wait for the connection
                    // to come back, or show the normal popup (which says what is wrong) instead.
                    if (generatorLaunch && !(await this.waitUntilConnected(GENERATOR_CONNECT_WAIT_MS))) {
                        KeeLog.info("Not connected to a password manager, so the generator is not shown.");
                        generatorLaunch = null;
                    }
                    if (generatorLaunch?.target.canInsert) {
                        contextTargets.set({
                            tabId: generatorLaunch.tabId,
                            frameId: generatorLaunch.frameId
                        });
                    } else {
                        contextTargets.clear();
                    }

                    const connectMessage = {
                        initialState: this.store.state
                    } as AddonMessage;
                    // A popup page in a tab of its own (the floating popup, see floatingPopup.ts)
                    // cannot use the active tab of its window, so it is told which tab it acts on.
                    // The toolbar popup has no sender tab and keeps finding the active tab itself.
                    if (popupInfo.floatingTabId !== undefined) {
                        connectMessage.targetTabId = popupInfo.floatingTabId;
                    } else if (p.sender?.tab?.id !== undefined) {
                        connectMessage.targetTabId = this.foregroundTabId;
                    }
                    if (generatorLaunch) connectMessage.generatorLaunch = generatorLaunch.target;
                    if (matchesLaunch) connectMessage.matchesLaunch = true;

                    if (matchedLogins.entries) {
                        connectMessage.entries = matchedLogins.entries;
                        connectMessage.frameId = matchedLogins.frameId;
                        connectMessage.tabId = matchedLogins.tabId;
                    }

                    try {
                        p.postMessage(connectMessage);
                    } catch (e) {
                        KeeLog.error("postMessage error", e);
                    }
                    this.browserPopupPort = p;

                    // Opening the popup shows the user the save offer or notification that
                    // highlighted the icon, so the highlight is removed. The badge keeps the
                    // number of matched entries, which is still true.
                    this.resetBrowserActionColor();
                    break;
                }
                case "page": {
                    const tabId = p.sender?.tab?.id;
                    if (tabId === undefined) {
                        // Not in a tab, e.g. (in Firefox) a web page frame inside another
                        // extension's background, sidebar or popup page. Nothing for us to do there.
                        KeeLog.debug("Ignoring page port with no sender tab");
                        try {
                            p.disconnect();
                        } catch (e) {
                            // Port already gone
                        }
                        break;
                    }
                    p.onMessage.addListener(pageMessageHandler.bind(p));

                    const frameId = p.sender.frameId;
                    const connectMessage = {
                        initialState: pageStateOf(this.store.state),
                        frameId,
                        tabId,
                        isForegroundTab: tabId === this.foregroundTabId
                    } as AddonMessage;

                    //TODO:f: This may be a potential performance improvement but, at least
                    // in Firefox, it isn't guaranteed that a reloading page has its port
                    // disconnected before the new one is connected. Since we may have the
                    // same tab and frame ids, we could end up breaking the new port instead.
                    // p.onDisconnect.addListener(() => {
                    //     const states = this.tabStates.get(tabId);
                    //     states.frames.delete(frameId);
                    //     states.framePorts.delete(frameId);
                    // });
                    this.createTabStateIfMissing(tabId);

                    if (frameId === 0) {
                        this.tabStates.get(tabId).url = p.sender.tab.url;

                        if (this.persistentTabStates.get(tabId)?.items?.length > 0) {
                            this.persistentTabStates.get(
                                tabId
                            ).items = this.persistentTabStates
                                .get(tabId)
                                .items.filter(
                                    item =>
                                        item.itemType !== "submittedData" ||
                                        item.creationDate > new Date(Date.now() - 3600000)
                                );
                        }
                    }
                    KeeLog.debug(
                        `Registering page port (tab ${tabId}, frame ${frameId}). Replaces an earlier port: ` +
                            this.tabStates.get(tabId).framePorts.has(frameId)
                    );
                    const hadEntries = this.tabStates.get(tabId).frames.get(frameId)?.entries?.length > 0;
                    this.tabStates.get(tabId).frames.set(frameId, new FrameState());
                    // Entries from the previous page of this frame were just discarded
                    if (hadEntries && tabId === this.foregroundTabId) {
                        commandManager.setupContextMenuItems();
                    }
                    this.tabStates.get(tabId).framePorts.set(frameId, p);
                    p.postMessage(connectMessage);
                    if (frameId === 0) {
                        let pageOrigin: string | null = null;
                        try {
                            pageOrigin = new URL(p.sender.url).origin;
                        } catch {
                            // No usable URL: no offer is sent.
                        }
                        getPasskeyManager().onTopFramePageConnected(tabId, pageOrigin);
                    }
                    break;
                }
                case "vault": {
                    p.onMessage.addListener(vaultMessageHandler.bind(p));
                    //TODO: below is too complex.? Maybe can close over the tabid/frameid or something?
                    /* Potentially could/should call messageCloseSession() when the port is disconnected but
                     earlier experience suggests disconnection does not occur before a new port is connected in Firefox due to a
                     bug (works fine in Chrome) so we would risk closing the freshly opened session instead.
                    p.onDisconnect.addListener(this.messageCloseSession();)
                    */
                    //TODO: Test again in Firefox to see if behaviour is now reliable enough. If not, enable the listener only for Chromium.
                    // Or maybe can pass the port metadata in case we can workaround the bug using some of that data?
                    // p.onDisconnect.addListener(port => {
                    //     // Only take action if the port we received this on is the same as the one we are currently tracking as active. This helps us to tidy up after the user closes the Kee Vault tab or navigates away from the site
                    //     //but ensures we don't close newly opened connections when an old port is closed (such as during page refreshes, extension updates, etc.)
                    //     if (port == this.vaultPort) {
                    //     // eslint-disable-next-line @typescript-eslint/no-empty-function
                    //     this.vaultPort = { postMessage: _msg => { } };
                    //     this.KeePassRPC.closeEventSession();
                    //     }
                    // });

                    const connectMessage = {
                        initialState: withoutPasskeySummaries(this.store.state),
                        frameId: p.sender.frameId,
                        tabId: p.sender.tab.id,
                        isForegroundTab: p.sender.tab.id === this.foregroundTabId
                    } as VaultMessage;

                    this.vaultPort = p;
                    p.postMessage(connectMessage);
                    break;
                }
            }
        };
    }

    frameIdWithMatchedLogins(frames: Map<number, FrameState>) {
        let frameId = -1;
        frames.forEach((frame, i) => {
            if (frameId == -1 && frame && frame.entries && frame.entries.length > 0) frameId = i;
        });
        return frameId;
    }

    async init(): Promise<boolean> {
        this._keeBrowserStartup();

        // This listener is called when a new account is logged in to within Kee Vault. It
        // does not require an active KPRPC event session for delivery
        accountManager.addListener(() => {
            // If there is a vault port available but no active session, we poke the content script to
            // reinitialise the connection if it now looks likely that it will succeed (as a result of
            // a new account being logged in to which has the required multi-session feature).
            // We don't bother with the WebSocket equivalent because that will automatically be tried
            // regularly anyway.
            // We also don't worry about kicking people off from active sessions if their license expires.
            // Only one Kee Vault can be connected, so the web app is not invited while the
            // desktop app is connected.
            if (
                accountManager.featureEnabledMultiSessionTypes &&
                !this.KeePassRPC.eventSessionManagerIsActive &&
                !this.KeePassRPC.websocketServerIsKeeVault
            ) {
                this.inviteKeeVaultConnection();
            }
        });

        await chrome.privacy.services.passwordSavingEnabled.set({
            value: false
        });

        if (chrome.runtime.lastError != null) {
            KeeLog.warn(
                "KeeFox was unable to disable built-in password manager saving - confusion may ensue! " +
                chrome.runtime.lastError.message
            );
        }
        return true;
    }

    notifyUser(notification: KeeNotification, nativeNotification?: NativeNotification) {
        this.removeUserNotifications((n: KeeNotification) => n.name != notification.name);
        this.store.addNotification(notification);
        this.configureBrowserActionIcon();
        if (nativeNotification) {
            chrome.notifications.create({
                type: "basic",
                iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                title: nativeNotification.title,
                message: nativeNotification.message
            });
        } else {
            if (configManager.current.notificationCountGeneric < 5) {
                chrome.notifications.create({
                    type: "basic",
                    iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                    title: $STR("notification_raised_title"),
                    message:
                        $STR("notification_yellow_background") +
                        "\n" +
                        $STR("notification_only_shown_some_times")
                });
                configManager.setASAP({
                    notificationCountGeneric: configManager.current.notificationCountGeneric + 1
                });
            }
        }
    }

    removeUserNotifications(unlessTrue: (notification: KeeNotification) => boolean) {
        this.store.updateNotifications(this.store.state.notifications.filter(unlessTrue));
    }

    configureBrowserActionIcon() {
        const actionConfig = new KeeBrowserActionIconConfiguration();

        actionConfig.saveAvailable = false;
        if (this.persistentTabStates.get(this.foregroundTabId)) {
            this.persistentTabStates
                .get(this.foregroundTabId)
                .items.forEach(item => {
                    if (item.itemType === "submittedData" && !item.quiet) {
                        actionConfig.saveAvailable = true;
                    }
                });
        }

        // The entries the popup would show for the foreground tab (see onPortConnected). Each
        // frame's entries are cleared when it asks for matches again or navigates, and replaced
        // when the page reports what it matched, so this follows what the user can see.
        actionConfig.matchedEntries = 0;
        const frames = this.tabStates.get(this.foregroundTabId)?.frames;
        if (frames) {
            const matchedFrameID = this.frameIdWithMatchedLogins(frames);
            if (matchedFrameID >= 0) {
                actionConfig.matchedEntries = frames.get(matchedFrameID).entries.length;
            }
        }

        actionConfig.connectionAvailable = this.store.state.connected;
        actionConfig.dbAvailable = this.store.state.KeePassDatabases.length > 0;
        actionConfig.notificationAvailable = this.store.state.notifications.length > 0;

        const iconPath = actionConfig.notificationAvailable || actionConfig.saveAvailable ? "/assets/images/highlight-48.png" : "/assets/images/48.png";
        const text = (!actionConfig.connectionAvailable || !actionConfig.dbAvailable) ? "OFF" : matchedEntriesBadgeText(actionConfig.matchedEntries);
        const color = !actionConfig.connectionAvailable ? "red" : !actionConfig.dbAvailable ? "orange" : "blue";
        const title = "Kee";
        chrome.action.setIcon({ path: iconPath });
        chrome.action.setBadgeText({ text: text });
        chrome.action.setBadgeBackgroundColor({ color: color });
        chrome.action.setTitle({title: title});
    }

    // Updates the action once a burst of match changes has settled. A frame's entries are cleared
    // when it asks for matches and set again moments later, when the page reports what it matched,
    // so updating at once would make the count flicker.
    scheduleBrowserActionUpdate() {
        clearTimeout(this.browserActionUpdateTimer);
        this.browserActionUpdateTimer = setTimeout(() => {
            this.browserActionUpdateTimer = undefined;
            this.configureBrowserActionIcon();
        }, BROWSER_ACTION_UPDATE_DELAY_MS);
    }

    resetBrowserActionColor() {
        chrome.action.setIcon({ path: "/assets/images/48.png" });
    }

    _keeBrowserStartup() {
        KeeLog.debug("Kee initialising");
        this.KeePassRPC = new jsonrpcClient(this.store);
        KeeLog.info(
            "Kee initialised OK although the connection to a KeePassRPC server is probably not established just yet..."
        );
    }

    // Temporarily disable Kee. Used (for e.g.) when KeePass is shut down.
    _pauseKee() {
        KeeLog.debug("Pausing Kee.");
        this.store.updateKeePassDatabases([]);
        fieldHints.clear();
        this.store.updateActiveKeePassDatabaseIndex(-1);
        this.store.updateConnected(false);
        this.store.updateConnectedWebsocket(false);
        this.store.updateConnectedKeeVaultDesktop(false);
        this.store.updateCurrentSearchTerm(null);
        this.store.updateSearchResults(null);
        signInFlow.clearAll();

        try {
            this.refreshFormStatus(Action.ResetForms);
        } catch (e) {
            KeeLog.error(
                "Uncaught exception posting message in _pauseKee: " + e.message + " : " + e.stack
            );
        }
        this.configureBrowserActionIcon();

        commandManager.setupContextMenuItems();

        KeeLog.info("Kee paused.");
    }

    _refreshKPDB() {
        this.getAllDatabases();
        KeeLog.debug("Refresh of Kee's view of the KeePass database initiated.");
    }

    inviteKeeVaultConnection() {
        if (this.vaultPort) {
            this.vaultPort.postMessage({
                protocol: VaultProtocol.Reconnect
            } as VaultMessage);
        }
    }

    updateKeePassDatabases(newDatabases: Database[]) {
        //TODO:5: To improve performance we might need to determine if anything
        // has actually changed before doing the dispatches and poking the
        // current tab frames to find entries
        let newDatabaseActiveIndex = -1;
        for (let i = 0; i < newDatabases.length; i++) {
            if (newDatabases[i].active) {
                newDatabaseActiveIndex = i;
                break;
            }
        }
        this.store.updateConnected(true);
        this.store.updateConnectedWebsocket(this.KeePassRPC.websocketSessionManagerIsActive);
        this.store.updateConnectedKeeVaultDesktop(this.KeePassRPC.websocketServerIsKeeVault);
        // Entry references in a flow go stale when the set of open databases changes. Refreshes
        // after a save keep the same set, so they must not reset the flows.
        // After a restart the store is empty until the first refresh, so restored flows survive that refresh.
        const previousDatabases = this.store.state.KeePassDatabases;
        if (previousDatabases.length > 0 && !sameFileNames(previousDatabases, newDatabases)) {
            signInFlow.clearAll();
        }
        this.store.updateKeePassDatabases(newDatabases);
        // Conditional passkey requests that are listening look again, since the databases may now hold credentials (F3).
        getPasskeyManager().refreshOffers();
        fieldHints.clear();
        this.store.updateActiveKeePassDatabaseIndex(newDatabaseActiveIndex);
        // The search term and results are kept while a database is open. The popup searches the
        // databases itself and runs the search again when KeePassDatabases changes (see
        // SearchInput.vue). With every database closed or locked, nothing is kept.
        if (newDatabases.length === 0) {
            this.store.updateSearchResults(null);
            this.store.updateCurrentSearchTerm(null);
        }

        KeeLog.info("Number of databases open: " + newDatabases.length);

        this.configureBrowserActionIcon();

        if (configManager.current.rememberMRUDB) {
            const MRUFN = this.getDatabaseFileName();
            if (MRUFN != null && MRUFN != undefined) configManager.current.keePassMRUDB = MRUFN;
            configManager.save();
        }

        try {
            this.refreshFormStatus(Action.DetectForms);
        } catch (e) {
            KeeLog.error(
                "Uncaught exception posting message in updateKeePassDatabases: " +
                e.message +
                " : " +
                e.stack
            );
        }

        commandManager.setupContextMenuItems();
    }

    private refreshFormStatus(action: Action) {
        this.tabStates.forEach((ts, tabId) => {
            // Page ports are stored under their sender's tab id (see onPortConnected)
            if (tabId !== this.foregroundTabId) return;

            ts.framePorts.forEach((port, key, map) => {
                try {
                    port.postMessage({ action } as AddonMessage);
                } catch (e) {
                    if (KeeLog && KeeLog.info) {
                        KeeLog.info(
                            "failed to request form field reset/update on tab " +
                            tabId +
                            ". Assuming port is broken (possible browser bug) and deleting the port. " +
                            "Kee may no longer work in the affected tab, if indeed the tab even " +
                            "exists any more. The exception that caused this is: " +
                            e.message +
                            " : " +
                            e.stack
                        );
                    }
                    map.delete(key);
                }
            }, this);
        }, this);
    }

    // if the MRU database is known, open that but otherwise send empty string which will cause user
    // to be prompted to choose a DB to open
    getKeePassFileNameToOpen() {
        let databaseFileName = configManager.current.keePassDBToOpen;
        if (databaseFileName == "" || this.isKeeVaultFileName(databaseFileName)) {
            databaseFileName = configManager.current.keePassMRUDB;
        }
        return !this.isKeeVaultFileName(databaseFileName) ? databaseFileName : "";
    }

    getVaultFileNameToOpen() {
        let databaseFileName = configManager.current.keePassDBToOpen;
        if (databaseFileName == "" || !this.isKeeVaultFileName(databaseFileName)) {
            databaseFileName = configManager.current.keePassMRUDB;
        }
        return this.isKeeVaultFileName(databaseFileName) ? databaseFileName : "";
    }

    isKeeVaultFileName(name: string) {
        if (name.indexOf("-") === -1) return false;
        if (name.indexOf("/") >= 0 || name.indexOf("\\") >= 0) return false;
        return true;
    }

    openKeePass() {
        if (this.KeePassRPC.websocketServerIsKeeVault) {
            KeeLog.info("Not opening KeePass because the Kee Vault desktop app is connected instead");
            return;
        }
        const hasWebsocketDBs = this.store.state.KeePassDatabases.some(
            db => db.sessionType === SessionType.Websocket
        );
        const supportsWebsocketFocus = this.store.state.KeePassDatabases.some(
            db =>
                db.sessionType === SessionType.Websocket &&
                FeatureFlags.serverSupportsOpenAndFocusDatabase(db.sessionFeatures)
        );

        if (hasWebsocketDBs && !supportsWebsocketFocus) {
            KeeLog.warn(
                "Can't open KeePass because KeePassRPC version does not support KPRPC_OPEN_AND_FOCUS_DATABASE"
            );
            return;
        }

        this.selectDatabase(
            this.getKeePassFileNameToOpen(),
            !hasWebsocketDBs,
            SessionType.Websocket
        );
    }

    async loginToPasswordManager() {
        if (this.KeePassRPC.websocketServerIsKeeVault) {
            await this.openKeeVault();
            return;
        }
        const sessionType = await this.selectAndFocusDatabase(
            this.getVaultFileNameToOpen(),
            this.getKeePassFileNameToOpen()
        );
        if (sessionType !== SessionType.Websocket) {
            await this.openKeeVaultWebApp();
        }
    }

    // Brings Kee Vault to the front: the desktop app when that is connected (and can be focused),
    // otherwise the web app's tab, opening one if there is none.
    async openKeeVault() {
        if (this.KeePassRPC.websocketServerIsKeeVault && this.KeePassRPC.websocketServerSupportsFocus) {
            this.selectDatabase(this.getVaultFileNameToOpen(), false, SessionType.Websocket);
            return;
        }
        await this.openKeeVaultWebApp();
    }

    async openKeeVaultWebApp() {
        const vaultTabs = await chrome.tabs.query({
            url: [
                "https://keevault.pm/*",
                "https://app-beta.kee.pm/*",
                "https://app-dev.kee.pm/*"
            ]
        });
        if (vaultTabs && vaultTabs[0]) {
            chrome.tabs.update(vaultTabs[0].id, { active: true });
            chrome.windows.update(vaultTabs[0].windowId, { focused: true });
        } else {
            chrome.tabs.create({
                url: "https://keevault.pm/",
                active: true
            });
        }
    }

    recordEntrySaveResult(saveType: "updated" | "created", entry?: Entry) {
        if (!entry) {
            this.store.updateSaveEntryResult({
                result: "error",
                receivedAt: new Date()
            } as SaveEntryResult);
            return false;
        } else {
            this.store.updateSaveEntryResult({
                result: saveType,
                receivedAt: new Date(),
                fileName: entry.database.fileName,
                uuid: entry.uuid
            } as SaveEntryResult);
            return true;
        }
    }

    /*******************************************
    / These functions are essentially wrappers for the actions that
    / Kee needs to take against KeePass via the KeePassRPC plugin connection.
    /*******************************************/

    getDatabaseName(index) {
        if (index == undefined) index = this.store.state.ActiveKeePassDatabaseIndex;
        if (
            this.store.state.KeePassDatabases.length > 0 &&
            this.store.state.KeePassDatabases[index] != null &&
            this.store.state.KeePassDatabases[index].root != null
        ) {
            return this.store.state.KeePassDatabases[index].name;
        } else return null;
    }

    getDatabaseFileName(index?) {
        if (index == undefined) index = this.store.state.ActiveKeePassDatabaseIndex;
        if (
            this.store.state.KeePassDatabases.length > 0 &&
            this.store.state.KeePassDatabases[index] != null &&
            this.store.state.KeePassDatabases[index].root != null
        ) {
            return this.store.state.KeePassDatabases[index].fileName;
        } else return null;
    }

    selectDatabase(fileName, requestReturnFocus, sessionType?: SessionType) {
        try {
            this.KeePassRPC.selectDB(fileName, requestReturnFocus, sessionType);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    selectAndFocusDatabase(vaultFileName: string, keepassFilename: string) {
        try {
            return this.KeePassRPC.selectAndFocusDatabase(vaultFileName, keepassFilename);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    async addLogin(
        entry: Entry,
        parentUUID: string,
        dbFileName: string,
        clearSubmittedData: () => void
    ) {
        try {
            const newEntry = await this.KeePassRPC.addLogin(entry, parentUUID, dbFileName);
            const success = this.recordEntrySaveResult("created", newEntry);
            if (success) clearSubmittedData();
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    async updateLogin(
        entry: Entry,
        oldLoginUUID: string,
        dbFileName: string,
        clearSubmittedData: () => void
    ) {
        try {
            const changedEntry = await this.KeePassRPC.updateLogin(entry, oldLoginUUID, dbFileName);
            const success = this.recordEntrySaveResult("updated", changedEntry);
            if (success) clearSubmittedData();
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    getAllDatabases() {
        try {
            return this.KeePassRPC.getAllDatabases();
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    async findLogins(fullURL, httpRealm, uuid, dbFileName, freeText, username) {
        try {
            return this.KeePassRPC.findLogins(
                fullURL,
                httpRealm,
                uuid,
                dbFileName,
                freeText,
                username
            );
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    launchLoginEditor(uuid, dbFileName) {
        try {
            this.KeePassRPC.launchLoginEditor(uuid, dbFileName);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    launchGroupEditor(uuid, dbFileName) {
        try {
            this.KeePassRPC.launchGroupEditor(uuid, dbFileName);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    async getPasswordProfiles() {
        try {
            return this.KeePassRPC.getPasswordProfiles();
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    // The site's rules for the generator's "Suitable for <host>" entry, or null when the connected
    // password manager cannot generate from a profile or the site has no usable rules.
    async siteRulesForGenerator(url: string, pageRulesText?: string): Promise<GeneratorSiteRules | null> {
        try {
            if (!this.KeePassRPC.supportsCustomPasswordProfile()) return null;
            const siteRules = siteRulesProfile(url, pageRulesText);
            return siteRules ? { host: siteRules.host, summary: siteRules.summary } : null;
        } catch (e) {
            KeeLog.warn("Could not read the password rules for this site: " + e);
            return null;
        }
    }

    async generatePasswordFromSiteRules(url: string, pageRulesText?: string): Promise<string> {
        const siteRules = siteRulesProfile(url, pageRulesText);
        if (!siteRules) throw new Error("No usable password rules for this site.");
        return this.KeePassRPC.generatePasswordFromProfile(siteRules.profile, url);
    }

    async generatePassword(profileName: string, url: string) {
        try {
            return this.KeePassRPC.generatePassword(profileName, url);
        } catch (e) {
            KeeLog.error(
                "Unexpected exception while connecting to KeePassRPC. Please inform the Kee team that they should be handling this exception: " +
                e
            );
            throw e;
        }
    }

    // Stores the backup of a password the user used. Only the password last generated is accepted.
    // Failures are logged without the password.
    async backupGeneratedPassword(password: string) {
        try {
            await this.KeePassRPC.backupGeneratedPassword(password);
        } catch (e) {
            KeeLog.warn("Kee could not back up the generated password: " + e);
        }
    }

    // Could use multiple callback functions but just one keeps KeePassRPC simpler
    // this is only called once no matter how many windows are open. so functions
    // within need to handle all open windows for now, that just means every
    // window although in future maybe there could be a need to store a list of
    // relevant windows and call those instead
    KPRPCListener(sig) {
        const sigTime = Date();

        KeeLog.debug("Signal received by KPRPCListener (" + sig + ") @" + sigTime);

        let refresh = false;

        switch (sig) {
            case "0":
                KeeLog.warn("KeePassRPC is requesting authentication [deprecated].");
                break;
            case "3":
                KeeLog.info("KeePass' currently active DB is about to be opened.");
                break;
            case "4":
                KeeLog.info("KeePass' currently active DB has just been opened.");
                refresh = true;
                break;
            case "5":
                KeeLog.info("KeePass' currently active DB is about to be closed.");
                break;
            case "6":
                KeeLog.info("KeePass' currently active DB has just been closed.");
                refresh = true;
                break;
            case "7":
                KeeLog.info("KeePass' currently active DB is about to be saved.");
                break;
            case "8":
                KeeLog.info("KeePass' currently active DB has just been saved.");
                refresh = true;
                break;
            case "9":
                KeeLog.info("KeePass' currently active DB is about to be deleted.");
                break;
            case "10":
                KeeLog.info("KeePass' currently active DB has just been deleted.");
                break;
            case "11":
                KeeLog.info("KeePass' active DB has been changed/selected.");
                refresh = true;
                break;
            case "12":
                KeeLog.info(
                    "KeePass is shutting down. [deprecated: Now inferred from connection loss]"
                );
                break;
            default:
                KeeLog.error("Invalid signal received by KPRPCListener (" + sig + ")");
                break;
        }

        if (!refresh) return;

        const now = new Date().getTime();
        if (refresh) {
            this.store.updateLastKeePassRPCRefresh(now);
            this._refreshKPDB();
        }

        KeeLog.debug("Signal handled. @" + sigTime);
    }

    // Tells a tab's top frame whether a credential is available for a conditional sign-in (F3). Only that frame's port
    // gets it, and only the boolean.
    sendSignInOffer(tabId: number, available: boolean) {
        sendPageOffer(this.tabStates.get(tabId)?.framePorts.get(0), available);
    }

    createTabStateIfMissing(tabId: number) {
        if (!this.tabStates.has(tabId)) {
            this.tabStates.set(tabId, new TabState());
        }
    }

    deleteTabState(tabId: number) {
        this.tabStates.delete(tabId);
    }

    // Opens the popup showing the password generator. insertFrom and target are set when the
    // generator may insert into a field (see commands.ts): the page frame is asked at once whether
    // that field can take a value, and the popup learns the answer when it connects. This must run
    // in the same turn as the click or key press that caused it, because some browsers only allow
    // the popup to be opened by the user.
    // clickedTabId is the tab the click happened in, when the browser told us.
    //
    // This must never ignore the request because Kee is not connected: a click on the menu item
    // can be what wakes a suspended background, which then knows nothing yet (not connected, no tabs,
    // no foreground tab). The popup waits for the connection before it shows the generator.
    initiatePasswordGeneration(
        insertFrom?: "contextMenu" | "command",
        target?: ContextTarget,
        clickedTabId?: number
    ) {
        const tabId = target?.tabId ?? clickedTabId ?? this.foregroundTabId;

        // The Kee Vault page has its own generator and no content script that the popup could insert with
        if (this.vaultPort?.sender?.tab?.id === tabId) {
            this.vaultPort.postMessage({
                protocol: VaultProtocol.ShowGenerator
            } as VaultMessage);
            chrome.tabs.update(tabId, { active: true });
            chrome.windows.update(this.vaultPort.sender.tab.windowId, { focused: true });
            return;
        }

        // This click woke a background that is still starting. The popup cannot be opened until the
        // toolbar action is enabled at the end of that, and nothing is known about the page yet.
        if (!isStartupComplete()) {
            void startupComplete.then(() => {
                generatorLaunches.begin(tabId);
                this.openPopupForGenerator(tabId);
            });
            return;
        }

        const framePort =
            insertFrom && target
                ? this.tabStates.get(target.tabId)?.framePorts.get(target.frameId)
                : undefined;
        if (framePort) {
            generatorLaunches.begin(target.tabId, target.frameId);
            try {
                framePort.postMessage({ action: Action.QueryGeneratorTarget, insertFrom });
            } catch (e) {
                KeeLog.debug("Could not ask the page about the field for the generator: " + e);
                generatorLaunches.answerReceived(target.tabId, target.frameId, undefined);
            }
        } else {
            // Nothing to fill (or the page is not connected to us): the generator can only copy
            generatorLaunches.begin(tabId);
        }
        this.openPopupForGenerator(tabId);
    }

    private waitUntilConnected(timeoutMs: number): Promise<boolean> {
        return waitUntil(() => this.store.state.connected, timeoutMs);
    }

    // Opens the popup for a launch (see generatorLaunch.ts and matchesLaunch.ts). The launch stays
    // recorded for a few seconds, so a popup that the user opens by hand will still use it.
    // The toolbar popup is used unless the floating popup is needed (see floatingPopup.ts): the
    // user always wants it, the tab's window has no toolbar, or the browser cannot open the toolbar
    // popup from code. If the browser refuses the toolbar popup at first (e.g. Firefox shows its
    // form history dropdown under the focused field), the frames of tabId are asked to blur their
    // focused field and the popup is opened again (see popupOpener.ts). The floating popup is the
    // fallback for when that fails too, and the notification is the last resort.
    // Looking up the tab's window first is fine even though this runs in the turn of the user's
    // click: Firefox 149+ and Chromium 127+ need no user gesture for openPopup, and the floating
    // popup is a window the extension may always create.
    private async openPopup(
        tabId: number,
        fallbackTitleKey: string,
        fallbackMessageKey: string,
        fallbackNoToolbarMessageKey: string,
        anchor?: ScreenAnchor,
        floatingWidth: number = FLOATING_POPUP_WIDTH
    ) {
        let targetWindowId: number | undefined;
        let targetWindowType: string | undefined;
        try {
            const tab = await chrome.tabs.get(tabId);
            targetWindowId = tab.windowId;
            targetWindowType = (await chrome.windows.get(tab.windowId)).type;
        } catch (e) {
            KeeLog.debug("Could not look up the window of tab " + tabId + ": " + e);
        }

        const openFloating = async () => {
            if (targetWindowId === undefined) return false;
            // The popup is bound to the tab by a launch token, but the foreground tab (used by the
            // menu and the toolbar) must still be the page the user was using
            if (this.foregroundTabId !== tabId) this.setForegroundTab(tabId);
            const opened = await floatingPopup.open({ tabId, windowId: targetWindowId }, anchor, floatingWidth);
            // Events for the new window can still have got in before the guard or after it ended
            if (this.foregroundTabId !== tabId) this.setForegroundTab(tabId);
            return opened;
        };

        const openPopupSupported = !!chrome.action.openPopup;
        if (
            shouldOpenFloatingPopupFirst({
                alwaysOpenFloatingPopup: !!configManager.current.alwaysOpenFloatingPopup,
                targetWindowType,
                openPopupSupported
            })
        ) {
            if (await openFloating()) return;
            KeeLog.warn("Could not open the floating popup");
        }
        // If it failed above, the toolbar popup is worth a try when the browser has one

        void openPopupWithRetry({
            openPopup: openPopupSupported ? () => chrome.action.openPopup() : undefined,
            dismissPageOverlays: () => this.dismissFieldOverlays(tabId),
            log: (message, level) => (level === "warn" ? KeeLog.warn(message) : KeeLog.debug(message)),
            fallback: async reason => {
                KeeLog.warn("Could not open the Kee popup automatically: " + reason);
                if (await openFloating()) return;
                chrome.notifications.create({
                    type: "basic",
                    iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                    title: $STR(fallbackTitleKey),
                    message: $STR(windowHasToolbar(targetWindowType) ? fallbackMessageKey : fallbackNoToolbarMessageKey)
                });
            }
        });
    }

    // The tab that a popup page acts on: the tab its floating launch was for, or the foreground tab
    // for the toolbar popup. port is the popup's port (the message handler's `this`).
    popupTargetTabId(port?: object): number {
        const info = this.popupPorts.get(port ?? this.browserPopupPort);
        return info?.floatingTabId ?? this.foregroundTabId;
    }

    private givenFrame(tabId: number, frameId: number) {
        const pagePort = this.tabStates.get(tabId)?.framePorts.get(frameId);
        return pagePort ? { tabId, frameId, pagePort: pagePort as object } : undefined;
    }

    // Replaced in main.ts with the function that also tells the tab's frames about the change
    setForegroundTab: (tabId: number) => void = tabId => {
        this.foregroundTabId = tabId;
    };

    // Every frame is asked, because the focused field can be in any of them. Only the frame whose
    // document has focus blurs anything. Messages on a port arrive in order, so a frame that was
    // asked about the generator's field (QueryGeneratorTarget) has already remembered it.
    private dismissFieldOverlays(tabId: number) {
        this.tabStates.get(tabId)?.framePorts.forEach(port => {
            try {
                port.postMessage({ action: Action.DismissFieldOverlays } as AddonMessage);
            } catch (e) {
                KeeLog.debug("Could not ask a frame to blur its field: " + e);
            }
        });
    }

    private openPopupForGenerator(tabId: number) {
        void this.openPopup(
            tabId,
            "generator_open_popup_title",
            "generator_open_popup_message",
            "generator_open_popup_message_no_toolbar"
        );
    }

    // Opens the popup showing the matching entries of the page frame whose login field icon the user
    // clicked. Called in the same turn as the click (see the note on initiatePasswordGeneration).
    // A background that is still starting waits for startupComplete, as the generator does.
    // anchor is where the user clicked, if known, so the floating popup can open next to it.
    showMatchesInPopup(tabId: number, frameId: number, anchor?: ScreenAnchor) {
        KeeLog.debug(`Opening the popup with the matches of tab ${tabId}, frame ${frameId}`);
        if (!isStartupComplete()) {
            void startupComplete.then(() => {
                matchesLaunches.begin(tabId, frameId);
                void this.openPopup(
                    tabId,
                    "matches_open_popup_title",
                    "matches_open_popup_message",
                    "matches_open_popup_message_no_toolbar",
                    anchor,
                    FLOATING_POPUP_MATCHES_WIDTH
                );
            });
            return;
        }
        matchesLaunches.begin(tabId, frameId);
        void this.openPopup(
                    tabId,
                    "matches_open_popup_title",
                    "matches_open_popup_message",
                    "matches_open_popup_message_no_toolbar",
                    anchor,
                    FLOATING_POPUP_MATCHES_WIDTH
                );
    }
}

export const kee = Kee.getInstance();
