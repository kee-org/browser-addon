// The consent window's side of the passkeyDialog port (PASSKEYS_PLAN 6.6, 6.7, SI-7, F-01). The
// session owns the port, the arming state and the user's choice. It has no DOM, no Vue and no
// browser globals: the window is given a port and a host, so the whole protocol is unit tested.

import { DialogAction, DialogKind, DialogPhase, Op, parseBackgroundToDialog } from "../passkeys/messages";
import type { BackgroundToDialog, DialogToBackground } from "../passkeys/messages";
import {
    approvalAllowed,
    ARMING_DISPLAY_MS,
    armingTransition,
    INITIAL_ARMING,
    initialChoice,
    nextArmingState,
    type ArmingEvent,
    type ArmingState,
    type SessionPhase
} from "./passkeyConsentState";

// Must match the port name the background listens for (src/background/passkeys/PasskeyManager.ts).
export const PORT_NAME = "passkeyDialog";
// Keeps the background's worker alive and tells it the window is still there (6.6, 9.4).
export const ALIVE_INTERVAL_MS = 10000;

// The subset of chrome.runtime.Port used here.
export interface ConsentPort {
    postMessage(message: unknown): void;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onDisconnect: { addListener(listener: () => void): void };
}

// The browser facts the session needs. Injected so the tests can drive time and focus.
export interface ConsentHost {
    now(): number;
    schedule(ms: number, run: () => void): void;
    setInterval(ms: number, run: () => void): void;
    hasFocus(): boolean;
    isVisible(): boolean;
}

export type ContextMessage = Extract<BackgroundToDialog, { kind: DialogKind.Context }>;

export interface ConsentSnapshot {
    phase: SessionPhase;
    context: ContextMessage | null;
    armed: boolean;
    choice: number | null;
    approvable: boolean;
}

type Listener = (snapshot: ConsentSnapshot) => void;

export class PasskeyConsentSession {
    private port: ConsentPort;
    private host: ConsentHost;
    private phase: SessionPhase = "connecting";
    private context: ContextMessage | null = null;
    private arming: ArmingState = INITIAL_ARMING;
    private choice: number | null = null;
    private approveSent = false;
    private tickPending = false;
    private listeners: Listener[] = [];

    constructor(port: ConsentPort, host: ConsentHost) {
        this.port = port;
        this.host = host;
    }

    // Connects to the background with the one-time token (read from the URL by the caller).
    start(token: string): void {
        this.port.onMessage.addListener(raw => this.onMessage(raw));
        this.port.onDisconnect.addListener(() => this.onDisconnect());
        this.send({ kind: DialogKind.Hello, token });
        this.host.setInterval(ALIVE_INTERVAL_MS, () => this.send({ kind: DialogKind.Alive }));
        this.onFocusFacts();
    }

    // Called on focus, blur and visibility changes, and once at start.
    onFocusFacts(): void {
        const visibleAndFocused = this.host.isVisible() && this.host.hasFocus();
        this.applyArming({ type: visibleAndFocused ? "visibleAndFocused" : "hiddenOrBlurred" });
    }

    // A blur always disarms, even if hasFocus() still reports true during the event (11.3 clause 2).
    onBlur(): void {
        this.applyArming({ type: "hiddenOrBlurred" });
    }

    // The user picked a database or an account. Indices refer to the lists in the context.
    choose(index: number | null): void {
        if (!this.context || this.phase !== "ready") return;
        if (index !== null && !isIndexOf(index, this.listLength())) return;
        this.choice = index;
        this.notify();
    }

    // Sends one decision. `isTrusted` is the event's isTrusted flag (the background also checks it).
    decide(action: DialogAction, event: { isTrusted: boolean }): void {
        if (!this.mayDecide(action)) return;
        if (action === DialogAction.Approve) this.approveSent = true;
        const selection = this.selectionFor(action);
        this.send({
            kind: DialogKind.Decide,
            action,
            trusted: event.isTrusted === true,
            focused: this.host.hasFocus(),
            ...(selection === undefined ? {} : { selection })
        } as DialogToBackground);
        this.notify();
    }

    snapshot(): ConsentSnapshot {
        const excluded = this.context?.excluded === true;
        const approvable =
            !this.approveSent &&
            approvalAllowed({ armed: this.arming.armed, phase: this.phase, excluded, choice: this.choice });
        return { phase: this.phase, context: this.context, armed: this.arming.armed, choice: this.choice, approvable };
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
        const before = this.arming;
        this.arming = nextArmingState(before, event, this.host.now());
        const transition = armingTransition(before, this.arming);
        if (transition === "armed") this.send({ kind: DialogKind.Armed });
        if (transition === "disarmed") this.send({ kind: DialogKind.Disarmed });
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
        const msg = parseBackgroundToDialog(raw);
        if (!msg) return;
        if (msg.kind === DialogKind.Context) this.onContext(msg);
        if (msg.kind === DialogKind.State) this.onState(msg.phase);
    }

    private onContext(msg: ContextMessage): void {
        if (this.context !== null || this.phase !== "connecting") return;
        this.context = msg;
        this.choice = initialChoice(this.listLength());
        this.phase = "ready";
        this.send({ kind: DialogKind.Rendered });
        this.notify();
    }

    private onState(phase: DialogPhase): void {
        if (this.phase === "closed" || this.phase === "connecting") return;
        if (phase === DialogPhase.Signing) this.phase = "signing";
        if (phase === DialogPhase.Done) this.phase = "done";
        if (phase === DialogPhase.Error) this.phase = "error";
        this.notify();
    }

    private onDisconnect(): void {
        if (this.phase !== "done") this.phase = "closed";
        this.notify();
    }

    // ---- helpers ------------------------------------------------------------------------------

    private mayDecide(action: DialogAction): boolean {
        if (action === DialogAction.Approve) return this.snapshot().approvable;
        if (action === DialogAction.Cancel || action === DialogAction.UseBrowser) {
            return this.phase === "ready" || this.phase === "error";
        }
        return false;
    }

    // Create sends the database index; get sends the candidate index. An excluded notice sends none.
    private selectionFor(action: DialogAction): object | undefined {
        if (action !== DialogAction.Approve || !this.context || this.context.excluded) return undefined;
        if (this.context.op === Op.Create) return { dbIndex: this.choice };
        return { candidateIndex: this.choice };
    }

    private listLength(): number {
        if (!this.context) return 0;
        const list = this.context.op === Op.Create ? this.context.databases : this.context.candidates;
        return list ? list.length : 0;
    }

    private send(message: DialogToBackground): void {
        try {
            this.port.postMessage(message);
        } catch {
            // The port is gone. The background ends the request when it notices (SI-8).
        }
    }

    private notify(): void {
        const current = this.snapshot();
        for (const listener of this.listeners) listener(current);
    }
}

function isIndexOf(index: number, length: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < length;
}
