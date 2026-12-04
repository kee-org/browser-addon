import { KeeLog } from "../common/Logger";
import { configManager } from "../common/ConfigManager";
import { Entry } from "../common/model/Entry";
import { NETWORK_AUTH_MAX_ENTRIES } from "../common/networkAuthMessages";
import punycode from "punycode/";
import { kee } from "./KF";
import { networkAuthTrustDecision } from "./networkAuthTrust";
import { toEntryViews, sortByRealm, usableNetworkAuthEntries } from "./networkAuthEntries";
import { AnsweredRequests } from "./networkAuthAnswers";
import {
    buildContext,
    displayHost,
    isPageRequest,
    mergeKeyOf,
    type ChallengeDetails,
    type WindowBounds
} from "./networkAuthContext";
import {
    NetworkAuthDialogs,
    type Credentials,
    type DialogHandle,
    type DialogOutcome,
    type DialogWindowApi,
    type PortLike
} from "./networkAuthDialogs";
import { RequestWatch } from "./networkAuthRequestWatch";
import { PendingSaves, entryForSave, type PendingSaveLogin } from "./networkAuthPendingSave";
import type { NetworkAuthContext } from "../common/networkAuthMessages";

// Requests Kee has already answered with credentials. Shared by all NetworkAuth instances, so a
// retry of the same request is never answered automatically.
export const answeredRequests = new AnsweredRequests();

// After "unlock", the database is polled this often, for at most this many polls (10 minutes).
export const UNLOCK_POLL_MS = 500;
export const UNLOCK_MAX_POLLS = (10 * 60 * 1000) / UNLOCK_POLL_MS;

// Where a login typed into the dialog would be saved.
export interface SaveTarget {
    dbName: string;
    dbFileName: string;
    groupUuid: string;
}

// What the dialog needs back in its hooks. Background-only: never sent to the window.
interface NetworkAuthDialogData {
    details: ChallengeDetails;
    rejected: boolean;
    // The target that was shown in the window's context, or null when saving is not offered.
    target: SaveTarget | null;
}

export interface NetworkAuthDeps {
    dialogs: NetworkAuthDialogs;
    requestWatch: RequestWatch;
    answers: AnsweredRequests;
    pendingSaves: PendingSaves;
    schedule(ms: number, fn: () => void): () => void;
    // Opens the database (or Kee Vault) so that the user can use Kee.
    unlock(): Promise<void>;
    isDatabaseOpen(): boolean;
    saveTarget(): SaveTarget | null;
    addEntry(entry: Entry, groupUuid: string, dbFileName: string): Promise<void>;
}

// 16 random bytes as 22 base64url characters, with no padding.
function newDialogToken(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function boundsOf(window: chrome.windows.Window | undefined): WindowBounds | null {
    if (!window) return null;
    return { left: window.left, top: window.top, width: window.width, height: window.height };
}

function chromeWindowsApi(): DialogWindowApi {
    return {
        create: async (url, size) => {
            const info: chrome.windows.CreateData = {
                type: "popup",
                focused: true,
                url,
                width: size.width,
                height: size.height
            };
            if (size.left !== undefined) info.left = size.left;
            if (size.top !== undefined) info.top = size.top;
            const created = await chrome.windows.create(info);
            if (typeof created?.id !== "number") throw new Error("network auth window could not be created");
            return created.id;
        },
        remove: async windowId => {
            await chrome.windows.remove(windowId);
        },
        parentBounds: async tabId => {
            if (tabId !== undefined) {
                try {
                    const tab = await chrome.tabs.get(tabId);
                    return boundsOf(await chrome.windows.get(tab.windowId));
                } catch {
                    // Fall back to the focused window below
                }
            }
            try {
                return boundsOf(await chrome.windows.getLastFocused());
            } catch {
                return null;
            }
        }
    };
}

// The default dependencies. Creating the dialog registry also listens for its windows and tabs closing.
function chromeDialogs(): NetworkAuthDialogs {
    const dialogs = new NetworkAuthDialogs({
        windows: chromeWindowsApi(),
        runtimeId: chrome.runtime.id,
        pageUrl: chrome.runtime.getURL("dist/dialogs/NetworkAuth.html"),
        newToken: newDialogToken,
        now: () => Date.now()
    });
    chrome.windows?.onRemoved?.addListener(windowId => dialogs.onWindowRemoved(windowId));
    chrome.tabs?.onRemoved?.addListener(tabId => dialogs.onTabRemoved(tabId));
    return dialogs;
}

// The database the user has open, or null when none is open.
function activeSaveTarget(): SaveTarget | null {
    const state = kee.store.state;
    const db = state.ActiveKeePassDatabaseIndex >= 0 ? state.KeePassDatabases[state.ActiveKeePassDatabaseIndex] : undefined;
    if (!db || !db.root || !db.fileName) return null;
    return {
        dbName: db.name,
        dbFileName: db.fileName,
        groupUuid: configManager.current.mruGroup?.[db.fileName] || db.root.uuid
    };
}

function scheduleTimeout(ms: number, fn: () => void): () => void {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
}

// Entries sorted for the window (realm matches first), with the display rows and the credentials in
// the same order. The credentials stay in the background.
function candidatesOf(matches: Entry[], realm: string | undefined) {
    const sorted = sortByRealm(matches, realm ?? "").slice(0, NETWORK_AUTH_MAX_ENTRIES);
    return {
        views: toEntryViews(sorted),
        credentials: sorted.map(entry => ({
            username: Entry.getUsernameField(entry).value,
            password: Entry.getPasswordField(entry).value
        }))
    };
}

export class NetworkAuth {
    private readonly deps: NetworkAuthDeps;
    private readonly dialogs: NetworkAuthDialogs;
    private readonly requestWatch: RequestWatch;
    private readonly answers: AnsweredRequests;
    private readonly pendingSaves: PendingSaves;
    // Manual outcomes whose save has been registered. Merged requests share one outcome object.
    private readonly registeredSaves = new WeakSet<object>();

    constructor(deps: Partial<NetworkAuthDeps> = {}) {
        this.requestWatch = deps.requestWatch ?? new RequestWatch(chrome.webRequest);
        this.answers = deps.answers ?? answeredRequests;
        this.dialogs = deps.dialogs ?? chromeDialogs();
        const schedule = deps.schedule ?? scheduleTimeout;
        const addEntry =
            deps.addEntry ?? ((entry, groupUuid, dbFileName) => kee.addLogin(entry, groupUuid, dbFileName, () => {}));
        this.pendingSaves =
            deps.pendingSaves ??
            new PendingSaves(this.requestWatch, login => this.saveLogin(login, addEntry), schedule);
        this.deps = {
            dialogs: this.dialogs,
            requestWatch: this.requestWatch,
            answers: this.answers,
            pendingSaves: this.pendingSaves,
            schedule,
            unlock: deps.unlock ?? (() => kee.loginToPasswordManager()),
            isDatabaseOpen: deps.isDatabaseOpen ?? (() => kee.store.state.ActiveKeePassDatabaseIndex >= 0),
            saveTarget: deps.saveTarget ?? activeSaveTarget,
            addEntry
        };
        this.dialogs.setHooks({ unlock: handle => this.onUnlock(handle) });
    }

    // Routes a connection from the chooser window (see main.ts).
    public onDialogPort(port: PortLike): void {
        this.dialogs.onPort(port);
    }

    public provideCredentialsAsyncBlockingCallback(
        requestDetails: ChallengeDetails,
        callback: (response: chrome.webRequest.BlockingResponse) => void
    ) {
        this.provideCredentialsAsync(requestDetails)
            .then(result => callback(result))
            .catch(reason => {
                KeeLog.error("AsyncBlockingCallback promise failed", reason);
                callback({ cancel: false });
            });
    }

    public async provideCredentialsAsync(
        requestDetails: ChallengeDetails
    ): Promise<chrome.webRequest.BlockingResponse> {
        KeeLog.debug("Considering handling request ID: " + requestDetails.requestId);

        const requestId = String(requestDetails.requestId);
        // Checked before anything else can answer this request, so a retry after a rejected login
        // is not answered automatically. A save waiting for this request is dropped: the server did
        // not accept that login.
        const rejected = this.answers.wasAnswered(requestId);
        if (rejected) this.pendingSaves.discard(requestId);

        if (!kee.store.state.connected) {
            return { cancel: false };
        }

        // The unlock and typed-login offers apply only to the page's own requests, never to
        // sub-resources or embedded frames, and only when the user has not turned them off.
        const offer = configManager.current.networkAuthOfferUnlockAndSave !== false && isPageRequest(requestDetails);

        if (!this.deps.isDatabaseOpen()) {
            if (!offer) return { cancel: false };
            return this.askWhileLocked(requestDetails, requestId, rejected);
        }

        KeeLog.info("Finding credentials for request ID: " + requestDetails.requestId);
        const matchedEntries = await this.findUsableEntries(requestDetails);
        if (matchedEntries === null) return { cancel: false };

        if (matchedEntries.length === 0) {
            if (!offer) return { cancel: false };
            return this.askForTypedLogin(requestDetails, requestId, rejected);
        }

        // Sub-frame / cross-site challenges may be raised by embedded third-party resources, so
        // they must never be answered automatically. They still reach the dialog below.
        const trust = networkAuthTrustDecision(requestDetails);
        if (!trust.allowed) {
            KeeLog.info(
                "Not auto-submitting credentials for request ID " +
                    requestDetails.requestId +
                    ": " +
                    trust.reason
            );
        }

        if (
            matchedEntries.length === 1 &&
            configManager.current.autoSubmitNetworkAuthWithSingleMatch &&
            trust.allowed &&
            !rejected
        ) {
            const entry = matchedEntries[0];
            this.answers.record(requestId);
            return {
                authCredentials: {
                    username: Entry.getUsernameField(entry).value,
                    password: Entry.getPasswordField(entry).value
                }
            };
        }

        if (rejected) {
            KeeLog.info(
                "Earlier credentials for request ID " +
                    requestDetails.requestId +
                    " were rejected, so asking the user instead of auto-submitting"
            );
        }

        const candidates = candidatesOf(matchedEntries, requestDetails.realm);
        const data: NetworkAuthDialogData = { details: requestDetails, rejected, target: this.targetFor(requestDetails, offer) };
        const context = this.contextFor(requestDetails, "choose", candidates.views, rejected, data.target);
        return this.askUser(requestId, requestDetails, context, candidates.credentials, data);
    }

    // The database is locked: offer to unlock it, then show what matches.
    private askWhileLocked(details: ChallengeDetails, requestId: string, rejected: boolean) {
        const data: NetworkAuthDialogData = { details, rejected, target: null };
        return this.askUser(requestId, details, buildContext(details, "locked", [], rejected), [], data);
    }

    // The database is open and nothing matches: offer to type a login.
    private askForTypedLogin(details: ChallengeDetails, requestId: string, rejected: boolean) {
        const data: NetworkAuthDialogData = { details, rejected, target: this.targetFor(details, true) };
        const context = this.contextFor(details, "manual", [], rejected, data.target);
        return this.askUser(requestId, details, context, [], data);
    }

    // Lookup for this request. Null when the lookup failed.
    private async findUsableEntries(details: ChallengeDetails): Promise<Entry[] | null> {
        const url = new URL(details.url);
        url.hostname = punycode.toUnicode(url.hostname);
        let result: Entry[];
        try {
            result = await kee.findLogins(url.href, details.realm, null, null, null, null);
        } catch (e) {
            KeeLog.warn("Could not find logins for request ID " + details.requestId, e);
            return null;
        }
        if (!result) return null;
        try {
            return usableNetworkAuthEntries(result, configManager.current.expiredEntriesMode, Date.now());
        } catch (e) {
            return null;
        }
    }

    // Where a typed login would be saved. Never for a proxy, and only when the offer applies.
    private targetFor(details: ChallengeDetails, offer: boolean): SaveTarget | null {
        if (!offer || details.isProxy) return null;
        return this.deps.saveTarget();
    }

    private contextFor(
        details: ChallengeDetails,
        mode: "choose" | "manual" | "locked",
        views: ReturnType<typeof candidatesOf>["views"],
        rejected: boolean,
        target: SaveTarget | null
    ): NetworkAuthContext {
        return { ...buildContext(details, mode, views, rejected), saveTarget: target?.dbName ?? null };
    }

    // Opens (or joins) the chooser for this request and waits for the outcome.
    private async askUser(
        requestId: string,
        details: ChallengeDetails,
        context: NetworkAuthContext,
        credentials: Credentials[],
        data: NetworkAuthDialogData
    ): Promise<chrome.webRequest.BlockingResponse> {
        const tabId = typeof details.tabId === "number" && details.tabId >= 0 ? details.tabId : undefined;

        // If the browser finishes or abandons the request while the window is open, the window stops
        // waiting for it.
        this.requestWatch.watch(requestId, {
            completed: () => this.dialogs.abandon(requestId),
            error: () => this.dialogs.abandon(requestId)
        });
        const outcome = await this.dialogs.present({
            requestId,
            key: mergeKeyOf(details),
            tabId,
            context,
            credentials,
            data
        });

        if (outcome.kind === "credentials") {
            this.requestWatch.unwatch(requestId);
            KeeLog.debug("Filling request ID: " + requestId);
            this.answers.record(requestId);
            return { authCredentials: outcome.credentials };
        }
        if (outcome.kind === "manual") {
            this.answers.record(requestId);
            if (outcome.save) {
                this.registerSaveOnce(outcome, data);
            } else {
                this.requestWatch.unwatch(requestId);
            }
            KeeLog.debug("Filling request ID with a login typed by the user: " + requestId);
            return { authCredentials: outcome.credentials };
        }
        this.requestWatch.unwatch(requestId);
        return { cancel: false };
    }

    // Registers the typed login for saving, once. Merged requests share the outcome, so the first call
    // to see it decides for all of them: it either registers the save (which watches every request of
    // the dialog) or unwatches them all. Later calls leave the watches alone.
    private registerSaveOnce(outcome: Extract<DialogOutcome, { kind: "manual" }>, data: NetworkAuthDialogData): void {
        if (this.registeredSaves.has(outcome)) return;
        this.registeredSaves.add(outcome);
        const target = data.target;
        if (!target) {
            for (const id of outcome.requestIds) this.requestWatch.unwatch(id);
            return;
        }
        const login: PendingSaveLogin = {
            url: data.details.url,
            realm: data.details.realm ?? "",
            title: displayHost(data.details.url),
            username: outcome.credentials.username,
            password: outcome.credentials.password,
            dbFileName: target.dbFileName,
            groupUuid: target.groupUuid
        };
        this.pendingSaves.add(outcome.requestIds, login);
    }

    private async saveLogin(login: PendingSaveLogin, addEntry: NetworkAuthDeps["addEntry"]): Promise<void> {
        try {
            await addEntry(entryForSave(login), login.groupUuid, login.dbFileName);
        } catch (e) {
            KeeLog.warn("Could not save the login typed for a network login request", e);
        }
    }

    // The user asked to unlock. Opens the database, then turns the window into the chooser or the
    // typed-login form, as the database and its entries allow.
    private onUnlock(handle: DialogHandle): void {
        const data = handle.data as NetworkAuthDialogData | undefined;
        if (!data) return;
        handle.update(this.lockedContext(data, true), []);
        void this.unlockThenShow(handle, data);
    }

    private lockedContext(data: NetworkAuthDialogData, unlocking: boolean): NetworkAuthContext {
        return { ...buildContext(data.details, "locked", [], data.rejected), unlocking };
    }

    private async unlockThenShow(handle: DialogHandle, data: NetworkAuthDialogData): Promise<void> {
        try {
            await this.deps.unlock();
        } catch (e) {
            KeeLog.warn("Could not unlock the database for a network login request", e);
            handle.update(this.lockedContext(data, false), []);
            return;
        }
        this.waitForDatabase(handle, data, 0);
    }

    private waitForDatabase(handle: DialogHandle, data: NetworkAuthDialogData, polls: number): void {
        // Nothing waits any more: the window settled, or every request of it was abandoned
        if (handle.requestIds.length === 0) return;
        if (this.deps.isDatabaseOpen()) {
            void this.showAfterUnlock(handle, data);
            return;
        }
        if (polls >= UNLOCK_MAX_POLLS) {
            handle.update(this.lockedContext(data, false), []);
            return;
        }
        this.deps.schedule(UNLOCK_POLL_MS, () => this.waitForDatabase(handle, data, polls + 1));
    }

    // The database is open now. Show its matches, or the typed-login form when nothing matches. Never
    // answers automatically: the user is already in the dialog.
    private async showAfterUnlock(handle: DialogHandle, data: NetworkAuthDialogData): Promise<void> {
        const matches = await this.findUsableEntries(data.details);
        if (matches === null) {
            handle.finish({ kind: "browserPrompt" });
            return;
        }
        const target = this.targetFor(data.details, true);
        data.target = target;
        if (matches.length === 0) {
            handle.update(this.contextFor(data.details, "manual", [], data.rejected, target), []);
            return;
        }
        const candidates = candidatesOf(matches, data.details.realm);
        handle.update(this.contextFor(data.details, "choose", candidates.views, data.rejected, target), candidates.credentials);
    }
}
