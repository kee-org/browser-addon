// The registry of network auth chooser windows. One window can answer several identical challenges
// (same tab, origin or proxy, and realm). The background keeps the credentials; the window only ever
// receives display rows and answers with an index.
//
// Security rules (each one is tested in src/tests/networkAuthRegistry.test.ts):
// - A port is bound only by a hello whose token matches an open, unbound dialog AND whose sender is
//   that dialog's window (isConsentWindowSender). Only a bound port can send decisions.
// - Credentials are never posted to a port. The context sent to the window has no credentials.
// - Every dialog settles exactly once. After that its window is closed and further messages ignored.
import { KeeLog } from "../common/Logger";
import {
    NETWORK_AUTH_MIN_DECISION_MS,
    parseFromDialog,
    type NetworkAuthContext,
    type NetworkAuthDialogMode,
    type NetworkAuthFromDialog
} from "../common/networkAuthMessages";
import { centredPosition, type ChallengeDetails, type WindowBounds } from "./networkAuthContext";
import { isConsentWindowSender, type ConsentSenderFacts } from "./passkeys/dialogPort";

export interface DialogWindowApi {
    // Creates a popup window and returns its id. Rejects when it cannot.
    create(url: string, size: { width: number; height: number; left?: number; top?: number }): Promise<number>;
    // Best effort.
    remove(windowId: number): Promise<void>;
    parentBounds(tabId: number | undefined): Promise<WindowBounds | null>;
}

export interface DialogDeps {
    windows: DialogWindowApi;
    runtimeId: string;
    // chrome.runtime.getURL("dist/dialogs/NetworkAuth.html"), without a query or fragment.
    pageUrl: string;
    // 22 base64url characters (16 random bytes).
    newToken(): string;
    now(): number;
}

export const DIALOG_WIDTH = 480;
export const DIALOG_HEIGHT = 560;

export interface Credentials {
    username: string;
    password: string;
}

export interface DialogRequest {
    requestId: string;
    // mergeKeyOf(details): requests with the same key share one window.
    key: string;
    tabId?: number;
    // requestCount is overwritten by the registry.
    context: NetworkAuthContext;
    // Background-only answers: credentials[i] answers context.entries[i]. Never sent to the window.
    credentials: Credentials[];
    // Background-only data the caller needs back in hooks (see DialogHandle.data). Never sent.
    data?: unknown;
}

export type DialogOutcome =
    | { kind: "credentials"; credentials: Credentials; entryIndex: number }
    // A login the user typed into the window. `save` is true only when the window showed a save
    // target. `requestIds` is filled in when the dialog settles: every request it answers gets the
    // same object, so the caller can register a save once for all of them.
    | { kind: "manual"; credentials: Credentials; save: boolean; requestIds: string[] }
    // Includes window closed, port gone, abandoned, and errors.
    | { kind: "browserPrompt" };

// Stage 2 hook. Stage 1 leaves it undefined. Typed logins are settled as a "manual" outcome instead.
export interface DialogHooks {
    unlock?(dialog: DialogHandle): void;
}

export interface DialogHandle {
    readonly token: string;
    readonly requestIds: string[];
    // The `data` given with the request that opened this dialog. Background-only.
    readonly data: unknown;
    // Replaces the context and credentials shown. Sends the context if the window is bound.
    update(context: NetworkAuthContext, credentials: Credentials[]): void;
    // Settles every request of this dialog with `outcome` and closes the window.
    finish(outcome: DialogOutcome): void;
}

// The part of a runtime Port the registry uses. chrome.runtime.Port satisfies it.
export interface PortLike {
    readonly sender?: ConsentSenderFacts;
    postMessage(message: unknown): void;
    disconnect?(): void;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: () => void): void };
}

interface PendingRequest {
    requestId: string;
    resolve(outcome: DialogOutcome): void;
}

interface OpenDialog {
    readonly token: string;
    readonly key: string;
    readonly tabId: number | undefined;
    readonly url: string;
    readonly data: unknown;
    // Resolves to the window id, or null when the window could not be created.
    windowReady: Promise<number | null>;
    windowId: number | null;
    context: NetworkAuthContext;
    credentials: Credentials[];
    readonly requests: Map<string, PendingRequest>;
    port: PortLike | null;
    contextSentAt: number;
    // An unlock was accepted and the context has not been updated since: a second one is ignored.
    unlockPending: boolean;
    settled: boolean;
}

export class NetworkAuthDialogs {
    private readonly deps: DialogDeps;
    private hooks: DialogHooks;
    private readonly byToken = new Map<string, OpenDialog>();
    private readonly byKey = new Map<string, OpenDialog>();
    private readonly byRequest = new Map<string, OpenDialog>();

    constructor(deps: DialogDeps, hooks: DialogHooks = {}) {
        this.deps = deps;
        this.hooks = hooks;
    }

    // Installs the hooks (NetworkAuth does this once, after it has been constructed).
    setHooks(hooks: DialogHooks): void {
        this.hooks = hooks;
    }

    // Resolves once the request is answered. Joins an open dialog for the same key when there is one.
    present(request: DialogRequest): Promise<DialogOutcome> {
        const requestId = String(request.requestId);
        // A repeated request id replaces the earlier wait, which the browser must answer itself.
        this.abandon(requestId);

        const existing = this.byKey.get(request.key);
        if (existing) {
            return new Promise<DialogOutcome>(resolve => {
                this.addRequest(existing, requestId, resolve);
                this.sendContext(existing);
            });
        }

        const token = this.deps.newToken();
        const dialog: OpenDialog = {
            token,
            key: request.key,
            tabId: request.tabId,
            data: request.data,
            url: this.deps.pageUrl + "#t=" + token,
            windowReady: Promise.resolve(null),
            windowId: null,
            context: { ...request.context, requestCount: 1 },
            credentials: request.credentials,
            requests: new Map(),
            port: null,
            contextSentAt: 0,
            unlockPending: false,
            settled: false
        };
        this.byToken.set(token, dialog);
        this.byKey.set(request.key, dialog);
        const outcome = new Promise<DialogOutcome>(resolve => this.addRequest(dialog, requestId, resolve));
        dialog.windowReady = this.openWindow(dialog);
        return outcome;
    }

    // Handles a runtime port that connected from an extension page. Only a valid hello binds it.
    onPort(port: PortLike): void {
        let bound: OpenDialog | null = null;
        let disconnected = false;

        port.onMessage.addListener(message => {
            if (disconnected) return;
            const parsed = parseFromDialog(message);
            if (!parsed) return;
            if (!bound) {
                if (parsed.kind === "hello") {
                    void this.bind(port, parsed.token, () => disconnected, dialog => {
                        bound = dialog;
                    });
                }
                return;
            }
            if (bound.settled) return;
            this.handleBound(bound, parsed);
        });

        port.onDisconnect.addListener(() => {
            disconnected = true;
            if (bound && !bound.settled) this.settle(bound, { kind: "browserPrompt" });
        });
    }

    onWindowRemoved(windowId: number): void {
        for (const dialog of [...this.byToken.values()]) {
            if (dialog.windowId === windowId) this.settle(dialog, { kind: "browserPrompt" });
        }
    }

    onTabRemoved(tabId: number): void {
        for (const dialog of [...this.byToken.values()]) {
            if (dialog.tabId === tabId) this.settle(dialog, { kind: "browserPrompt" });
        }
    }

    // Stops waiting for one request. Its outcome is browserPrompt. The window closes when no request
    // remains, and otherwise shows the new count.
    abandon(requestId: string | number): void {
        const key = String(requestId);
        const dialog = this.byRequest.get(key);
        if (!dialog) return;
        const request = dialog.requests.get(key);
        this.byRequest.delete(key);
        dialog.requests.delete(key);
        request?.resolve({ kind: "browserPrompt" });
        if (dialog.requests.size === 0) {
            this.settle(dialog, { kind: "browserPrompt" });
        } else {
            this.sendContext(dialog);
        }
    }

    pendingCount(): number {
        return this.byToken.size;
    }

    private addRequest(dialog: OpenDialog, requestId: string, resolve: (outcome: DialogOutcome) => void): void {
        dialog.requests.set(requestId, { requestId, resolve });
        this.byRequest.set(requestId, dialog);
    }

    private async openWindow(dialog: OpenDialog): Promise<number | null> {
        const parent = await this.parentBoundsOf(dialog.tabId);
        const position = centredPosition(parent, DIALOG_WIDTH, DIALOG_HEIGHT);
        try {
            const windowId = await this.deps.windows.create(dialog.url, {
                width: DIALOG_WIDTH,
                height: DIALOG_HEIGHT,
                ...position
            });
            dialog.windowId = windowId;
            // Settled while the window was being created, so it is closed straight away
            if (dialog.settled) this.closeWindow(windowId);
            return windowId;
        } catch (e) {
            KeeLog.warn("Could not open the network login window", e);
            this.settle(dialog, { kind: "browserPrompt" });
            return null;
        }
    }

    // The parent window's bounds, or null when they cannot be read. The dialog opens regardless.
    private async parentBoundsOf(tabId: number | undefined): Promise<WindowBounds | null> {
        try {
            return await this.deps.windows.parentBounds(tabId);
        } catch {
            return null;
        }
    }

    private async bind(
        port: PortLike,
        token: string,
        isDisconnected: () => boolean,
        onBound: (dialog: OpenDialog) => void
    ): Promise<void> {
        const dialog = this.byToken.get(token);
        if (!dialog || dialog.settled || dialog.port) return;
        // The window may still be being created. Wait for it; a hello is never dropped for that.
        const windowId = await dialog.windowReady;
        if (windowId === null || dialog.settled || dialog.port || isDisconnected()) return;
        const expected = { runtimeId: this.deps.runtimeId, windowId, pageUrl: this.deps.pageUrl };
        if (!isConsentWindowSender(port.sender, expected)) {
            KeeLog.warn("Ignored a network login window hello from an unexpected sender");
            return;
        }
        dialog.port = port;
        onBound(dialog);
        dialog.contextSentAt = this.deps.now();
        this.sendContext(dialog);
    }

    private handleBound(dialog: OpenDialog, message: NetworkAuthFromDialog): void {
        switch (message.kind) {
            case "choose": {
                if (!this.decisionAllowed(dialog, message.trusted)) return;
                if (dialog.context.mode !== "choose") return;
                if (message.index >= dialog.credentials.length) return;
                this.settle(dialog, {
                    kind: "credentials",
                    credentials: dialog.credentials[message.index],
                    entryIndex: message.index
                });
                return;
            }
            case "browserPrompt":
                this.settle(dialog, { kind: "browserPrompt" });
                return;
            case "unlock":
                if (!this.decisionAllowed(dialog, message.trusted)) return;
                if (dialog.context.mode !== "locked" || dialog.context.unlocking || dialog.unlockPending) return;
                dialog.unlockPending = true;
                this.hooks.unlock?.(this.handleFor(dialog));
                return;
            case "manual": {
                if (!this.decisionAllowed(dialog, message.trusted)) return;
                const mode: NetworkAuthDialogMode = dialog.context.mode;
                if (mode !== "manual" && mode !== "choose") return;
                // An empty login is not a login
                if (message.username === "" && message.password === "") return;
                this.settle(dialog, {
                    kind: "manual",
                    credentials: { username: message.username, password: message.password },
                    save: message.save && dialog.context.saveTarget !== null,
                    requestIds: []
                });
                return;
            }
            default:
                // hello (already bound) and alive need no action
                return;
        }
    }

    // A trusted decision that arrives too soon after the window showed its context is ignored, so a
    // click or key press meant for the page cannot land on a window that just opened.
    private decisionAllowed(dialog: OpenDialog, trusted: boolean): boolean {
        return trusted === true && this.deps.now() - dialog.contextSentAt >= NETWORK_AUTH_MIN_DECISION_MS;
    }

    private update(dialog: OpenDialog, context: NetworkAuthContext, credentials: Credentials[]): void {
        if (dialog.settled) return;
        dialog.credentials = credentials;
        dialog.contextSentAt = this.deps.now();
        dialog.context = { ...context, requestCount: dialog.requests.size };
        dialog.unlockPending = false;
        this.sendContext(dialog);
    }

    private handleFor(dialog: OpenDialog): DialogHandle {
        return {
            token: dialog.token,
            get requestIds() {
                return [...dialog.requests.keys()];
            },
            data: dialog.data,
            update: (context, credentials) => this.update(dialog, context, credentials),
            finish: outcome => this.settle(dialog, outcome)
        };
    }

    // Sends the current context with the current request count. Never includes credentials.
    private sendContext(dialog: OpenDialog): void {
        if (!dialog.port) return;
        dialog.context = { ...dialog.context, requestCount: dialog.requests.size };
        try {
            dialog.port.postMessage(dialog.context);
        } catch (e) {
            // The window has gone away. Its disconnect or removal settles the dialog.
            KeeLog.debug("Could not send to the network login window: " + String(e));
        }
    }

    // Settles every request of the dialog with `outcome`, then closes the window. Only the first call
    // has an effect.
    private settle(dialog: OpenDialog, outcome: DialogOutcome): void {
        if (dialog.settled) return;
        dialog.settled = true;
        this.byToken.delete(dialog.token);
        if (this.byKey.get(dialog.key) === dialog) this.byKey.delete(dialog.key);
        const requests = [...dialog.requests.values()];
        dialog.requests.clear();
        const requestIds = requests.map(request => request.requestId);
        const shared: DialogOutcome = outcome.kind === "manual" ? { ...outcome, requestIds } : outcome;
        for (const request of requests) {
            if (this.byRequest.get(request.requestId) === dialog) this.byRequest.delete(request.requestId);
            request.resolve(shared);
        }
        if (dialog.windowId !== null) this.closeWindow(dialog.windowId);
    }

    private closeWindow(windowId: number): void {
        try {
            Promise.resolve(this.deps.windows.remove(windowId)).catch(() => undefined);
        } catch {
            // Already gone
        }
    }
}
