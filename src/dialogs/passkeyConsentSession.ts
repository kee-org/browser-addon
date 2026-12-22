// The consent window's side of the passkeyDialog port (PASSKEYS_PLAN 6.6, 6.7, SI-7, F-01). The
// session owns the port, the arming state and the user's choice. It has no DOM, no Vue and no
// browser globals: the window is given a port and a host, so the whole protocol is unit tested.

import { DialogAction, DialogKind, DialogPhase, Op, parseBackgroundToDialog } from "../passkeys/messages";
import type { BackgroundToDialog, DialogToBackground } from "../passkeys/messages";
import {
    initialSaveTo,
    savePayloadFor,
    saveSourceOf,
    selectDatabase,
    selectExisting,
    selectGroup,
    selectMode,
    type SaveMode,
    type SaveSource,
    type SaveTo
} from "./passkeyConsentView";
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
    // Closes this window. Called when the worker's port goes away (the request is over with it).
    closeWindow?(): void;
}

export type ContextMessage = Extract<BackgroundToDialog, { kind: DialogKind.Context }>;

export interface ConsentSnapshot {
    phase: SessionPhase;
    context: ContextMessage | null;
    armed: boolean;
    // The get candidate chosen. Unused for create (see saveTo).
    choice: number | null;
    // The create "Save to" choice; null for get.
    saveTo: SaveTo | null;
    approvable: boolean;
    // The background's error code, set only in the error phase (for example PASSKEY_SIGNATURE_INVALID).
    errorCode: string | null;
}

type Listener = (snapshot: ConsentSnapshot) => void;

export class PasskeyConsentSession {
    private port: ConsentPort;
    private host: ConsentHost;
    private phase: SessionPhase = "connecting";
    private context: ContextMessage | null = null;
    private arming: ArmingState = INITIAL_ARMING;
    private choice: number | null = null;
    private saveTo: SaveTo | null = null;
    private errorCode: string | null = null;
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

    // The user picked a candidate (get). Indices refer to the candidate list in the context.
    choose(index: number | null): void {
        if (!this.context || this.context.op !== Op.Get || this.phase !== "ready") return;
        if (index !== null && !isIndexOf(index, this.candidateCount())) return;
        this.choice = index;
        this.notify();
    }

    // The create "Save to" choices. Each returns nothing; an invalid choice is ignored.
    chooseSaveMode(mode: SaveMode): void {
        this.updateSaveTo(source => selectMode(source, this.currentSaveTo(), mode));
    }

    chooseDatabase(dbIndex: number): void {
        this.updateSaveTo(source => selectDatabase(source, this.currentSaveTo(), dbIndex));
    }

    chooseGroup(groupIndex: number): void {
        this.updateSaveTo(source => selectGroup(source, this.currentSaveTo(), groupIndex));
    }

    chooseExisting(existingIndex: number): void {
        this.updateSaveTo(source => selectExisting(source, this.currentSaveTo(), existingIndex));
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
            approvalAllowed({ armed: this.arming.armed, phase: this.phase, excluded, choice: this.choiceForApproval() });
        return {
            phase: this.phase,
            context: this.context,
            armed: this.arming.armed,
            choice: this.choice,
            saveTo: this.saveTo,
            approvable,
            errorCode: this.errorCode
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
        if (msg.kind === DialogKind.State) this.onState(msg.phase, msg.errorCode ?? null);
    }

    private onContext(msg: ContextMessage): void {
        if (this.context !== null || this.phase !== "connecting") return;
        this.context = msg;
        this.choice = initialChoice(this.candidateCount());
        this.saveTo = msg.op === Op.Create ? initialSaveTo(saveSourceOf(msg)) : null;
        this.phase = "ready";
        this.send({ kind: DialogKind.Rendered });
        this.notify();
    }

    private onState(phase: DialogPhase, errorCode: string | null): void {
        // The request is over (any terminal state, or no request for this page). This is sent even before the
        // context arrives, when the request ended while the page was opening.
        if (phase === DialogPhase.Closed) return this.finish();
        if (this.phase === "closed" || this.phase === "connecting") return;
        if (phase === DialogPhase.Signing) this.phase = "signing";
        if (phase === DialogPhase.Done) this.phase = "done";
        if (phase === DialogPhase.Error) {
            this.phase = "error";
            this.errorCode = errorCode;
        }
        this.notify();
    }

    private onDisconnect(): void {
        // The background that owned the request is gone (a worker stop or reload), so nothing here can finish
        // it. Close the page rather than leave a dialog whose buttons do nothing (PASSKEYS_PLAN 9.4, 16.3 10).
        this.finish();
    }

    // Shows the request as closed (unless it already finished) and closes this page: the window, or the popup.
    private finish(): void {
        if (this.phase !== "done") this.phase = "closed";
        this.notify();
        this.host.closeWindow?.();
    }

    // ---- helpers ------------------------------------------------------------------------------

    private mayDecide(action: DialogAction): boolean {
        if (action === DialogAction.Approve) return this.snapshot().approvable;
        if (action === DialogAction.Cancel || action === DialogAction.UseBrowser) {
            return this.phase === "ready" || this.phase === "error";
        }
        // Conditional requests only (F3), and only when the clicked frame has password matches.
        if (action === DialogAction.ShowPasswords) {
            return this.phase === "ready" && this.context?.conditional === true && this.context.passwordsAvailable === true;
        }
        return false;
    }

    // Create sends the "Save to" selection; get sends the candidate index. An excluded notice sends none.
    private selectionFor(action: DialogAction): object | undefined {
        if (action !== DialogAction.Approve || !this.context || this.context.excluded) return undefined;
        if (this.context.op === Op.Create) return this.createPayload() ?? undefined;
        return { candidateIndex: this.choice };
    }

    // For approval: a get needs a candidate choice; a create needs a complete "Save to" choice.
    private choiceForApproval(): number | null {
        if (!this.context || this.context.op === Op.Get) return this.choice;
        return this.createPayload() === null ? null : 0;
    }

    // The create payload for the current "Save to" choice, or null when the choice is incomplete.
    private createPayload(): object | null {
        const source = this.createSource();
        return source && this.saveTo ? savePayloadFor(source, this.saveTo) : null;
    }

    private createSource(): SaveSource | null {
        return this.context && this.context.op === Op.Create ? saveSourceOf(this.context) : null;
    }

    private currentSaveTo(): SaveTo {
        return this.saveTo ?? { mode: "new", dbIndex: null, groupIndex: null, existingIndex: null };
    }

    // Applies a change to the "Save to" choice when the window is ready and the change is valid.
    private updateSaveTo(change: (source: SaveSource) => SaveTo | null): void {
        const source = this.createSource();
        if (!source || this.phase !== "ready") return;
        const next = change(source);
        if (next === null) return;
        this.saveTo = next;
        this.notify();
    }

    private candidateCount(): number {
        return this.context?.candidates ? this.context.candidates.length : 0;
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
