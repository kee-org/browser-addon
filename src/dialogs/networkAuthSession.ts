// The network auth window's side of the networkAuthDialog port. The session owns the port, the arming
// state and the user's choice. It has no DOM, no Vue and no browser globals: the window is given a
// port and a host, so the whole protocol is unit tested. Arming reuses the passkey consent rules, so a
// click or key press meant for the page cannot choose a login before the window has been in front.

import {
    NETWORK_AUTH_ALIVE_INTERVAL_MS,
    NETWORK_AUTH_MAX_SECRET,
    parseToDialog,
    type NetworkAuthContext,
    type NetworkAuthFromDialog
} from "../common/networkAuthMessages";
import {
    ARMING_DISPLAY_MS,
    INITIAL_ARMING,
    nextArmingState,
    type ArmingEvent,
    type ArmingState
} from "./passkeyConsentState";

// The subset of chrome.runtime.Port used here.
export interface DialogPort {
    postMessage(message: unknown): void;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: () => void): void };
}

// The browser facts the session needs. Injected so the tests can drive time and focus.
export interface DialogHost {
    now(): number;
    schedule(ms: number, run: () => void): void;
    setInterval(ms: number, run: () => void): void;
    hasFocus(): boolean;
    isVisible(): boolean;
}

// "connecting": no context yet. "ready": a context is shown. "done": a decision was sent.
// "closed": the port went away before a decision.
export type NetworkAuthPhase = "connecting" | "ready" | "done" | "closed";

export interface NetworkAuthSnapshot {
    phase: NetworkAuthPhase;
    context: NetworkAuthContext | null;
    armed: boolean;
    canChoose: boolean;
    canUnlock: boolean;
    canSubmitManual: boolean;
}

type Listener = (snapshot: NetworkAuthSnapshot) => void;

export class NetworkAuthSession {
    private port: DialogPort;
    private host: DialogHost;
    private phase: NetworkAuthPhase = "connecting";
    private context: NetworkAuthContext | null = null;
    private arming: ArmingState = INITIAL_ARMING;
    private tickPending = false;
    // True once an unlock was asked for under the current context. Reset by every new context.
    private unlockAsked = false;
    private listeners: Listener[] = [];

    constructor(port: DialogPort, host: DialogHost) {
        this.port = port;
        this.host = host;
    }

    // Connects to the background with the one-time token (read from the URL by the caller).
    start(token: string): void {
        this.port.onMessage.addListener(raw => this.onMessage(raw));
        this.port.onDisconnect.addListener(() => this.onDisconnect());
        this.send({ kind: "hello", token });
        this.host.setInterval(NETWORK_AUTH_ALIVE_INTERVAL_MS, () => this.send({ kind: "alive" }));
        this.onFocusFacts();
    }

    // Called on focus, blur and visibility changes, and once at start.
    onFocusFacts(): void {
        const visibleAndFocused = this.host.isVisible() && this.host.hasFocus();
        this.applyArming({ type: visibleAndFocused ? "visibleAndFocused" : "hiddenOrBlurred" });
    }

    // A blur always disarms, even if hasFocus() still reports true during the event.
    onBlur(): void {
        this.applyArming({ type: "hiddenOrBlurred" });
    }

    // The user picked a login. `index` is the entry's index in the context. Only one decision is sent.
    choose(index: number, event: { isTrusted: boolean }): void {
        if (!this.canChoose()) return;
        if (!this.context || !this.context.entries.some(entry => entry.index === index)) return;
        this.send({ kind: "choose", index, trusted: event.isTrusted === true });
        this.phase = "done";
        this.notify();
    }

    // The user asked Kee to unlock the database. Sent at most once per context. Stays "ready": the
    // background answers with a new context once the database is open or the attempt has failed.
    requestUnlock(event: { isTrusted: boolean }): void {
        if (!this.canUnlock()) return;
        this.unlockAsked = true;
        this.send({ kind: "unlock", trusted: event.isTrusted === true });
        this.notify();
    }

    // The user typed a login. The password leaves this object only in this one message: nothing here
    // keeps it. Returns false when nothing was sent.
    submitManual(username: string, password: string, save: boolean, event: { isTrusted: boolean }): boolean {
        if (!this.canSubmitManual()) return false;
        if (username === "" && password === "") return false;
        if (username.length > NETWORK_AUTH_MAX_SECRET || password.length > NETWORK_AUTH_MAX_SECRET) return false;
        this.send({
            kind: "manual",
            username,
            password,
            save: save && this.context?.saveTarget !== null,
            trusted: event.isTrusted === true
        });
        this.phase = "done";
        this.notify();
        return true;
    }

    // The user wants the browser's own login prompt (or Esc). Needs no arming: it is the safe choice.
    useBrowserPrompt(): void {
        if (this.phase !== "ready") return;
        this.send({ kind: "browserPrompt" });
        this.phase = "done";
        this.notify();
    }

    snapshot(): NetworkAuthSnapshot {
        return {
            phase: this.phase,
            context: this.context,
            armed: this.arming.armed,
            canChoose: this.canChoose(),
            canUnlock: this.canUnlock(),
            canSubmitManual: this.canSubmitManual()
        };
    }

    // Calls the listener now and after every change. Returns a function that removes it.
    subscribe(listener: Listener): () => void {
        this.listeners.push(listener);
        listener(this.snapshot());
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    // ---- arming -------------------------------------------------------------------------------

    private applyArming(event: ArmingEvent): void {
        this.arming = nextArmingState(this.arming, event, this.host.now());
        this.scheduleTick();
        this.notify();
    }

    // While focused but not yet armed, wake up when the delay has passed. Only one timer is pending.
    private scheduleTick(): void {
        if (this.tickPending || this.arming.since === null || this.arming.armed) return;
        const wait = Math.max(1, this.arming.since + ARMING_DISPLAY_MS - this.host.now());
        this.tickPending = true;
        this.host.schedule(wait, () => {
            this.tickPending = false;
            this.applyArming({ type: "tick" });
        });
    }

    // ---- background messages --------------------------------------------------------------------

    private onMessage(raw: unknown): void {
        const context = parseToDialog(raw);
        if (!context) return;
        if (this.phase === "done" || this.phase === "closed") return;
        this.context = context;
        this.unlockAsked = false;
        if (this.phase === "connecting") this.phase = "ready";
        this.notify();
    }

    private onDisconnect(): void {
        if (this.phase !== "done") this.phase = "closed";
        this.notify();
    }

    // ---- helpers ------------------------------------------------------------------------------

    private canChoose(): boolean {
        return this.arming.armed && this.phase === "ready" && this.context?.mode === "choose";
    }

    private canUnlock(): boolean {
        return (
            this.arming.armed &&
            this.phase === "ready" &&
            this.context?.mode === "locked" &&
            this.context.unlocking !== true &&
            !this.unlockAsked
        );
    }

    // Enabled for a typed login in manual and choose modes. Whether a login can be sent also depends
    // on the fields being filled in, which submitManual checks.
    private canSubmitManual(): boolean {
        return (
            this.arming.armed &&
            this.phase === "ready" &&
            (this.context?.mode === "manual" || this.context?.mode === "choose")
        );
    }

    private send(message: NetworkAuthFromDialog): void {
        try {
            this.port.postMessage(message);
        } catch {
            // The port is gone. The background settles the requests when it notices.
        }
    }

    private notify(): void {
        const current = this.snapshot();
        for (const listener of this.listeners) listener(current);
    }
}
