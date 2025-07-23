// Pure state for the passkey consent window (PASSKEYS_PLAN 11.3, 6.6, F-01). No DOM, no browser APIs,
// so every rule here is unit tested. The session (passkeyConsentSession.ts) wires these to the port.

// The dialog reports `armed` only after the window has been visible and focused for this long (11.3).
// The background enforces the same delay (SI-7, ARMING_MS), counted from when it receives `armed`.
export const ARMING_DISPLAY_MS = 750;

export interface ArmingState {
    readonly since: number | null;
    readonly armed: boolean;
}

export const INITIAL_ARMING: ArmingState = Object.freeze({ since: null, armed: false });

export type ArmingEvent = { type: "visibleAndFocused" } | { type: "hiddenOrBlurred" } | { type: "tick" };

// Visible and focused time counts from the first focused event. Any blur or hide resets it. Repeated
// focus events do not restart it, because the window has been continuously focused.
export function nextArmingState(state: ArmingState, event: ArmingEvent, now: number): ArmingState {
    if (event.type === "hiddenOrBlurred") return INITIAL_ARMING;
    const since = event.type === "visibleAndFocused" ? (state.since ?? now) : state.since;
    if (since === null) return INITIAL_ARMING;
    return { since, armed: now - since >= ARMING_DISPLAY_MS };
}

// What, if anything, the dialog must tell the background about a change of arming state.
export function armingTransition(before: ArmingState, after: ArmingState): "armed" | "disarmed" | null {
    if (!before.armed && after.armed) return "armed";
    if (before.armed && !after.armed) return "disarmed";
    return null;
}

// The dialog's own view of its phase. The background sends `state` for signing, done and error.
export type SessionPhase = "connecting" | "ready" | "signing" | "done" | "error" | "closed";

// Approval is possible only when the window is armed and ready, and a database or account has been
// chosen. An excluded-credential notice needs no choice: its OK button is the acknowledgement.
export function approvalAllowed(input: { armed: boolean; phase: SessionPhase; excluded: boolean; choice: number | null }): boolean {
    if (!input.armed || input.phase !== "ready") return false;
    return input.excluded || input.choice !== null;
}

// A single candidate or database is pre-selected (the background also accepts it); several are not.
export function initialChoice(count: number): number | null {
    return count === 1 ? 0 : null;
}

// The consent window URL carries the one-time token in its fragment as #t=<22 base64url characters>.
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{22}$/;

// Reads the token from the location and removes the fragment from the address bar (F-01, 11.1), even
// when the token is missing or malformed. Returns the token, or null.
export function takeTokenFromLocation(
    location: { hash: string; pathname: string; search: string },
    history: { replaceState(data: unknown, title: string, url: string): void }
): string | null {
    const value = new URLSearchParams(location.hash.replace(/^#/, "")).get("t");
    history.replaceState(null, "", location.pathname + location.search);
    return value !== null && TOKEN_FORMAT.test(value) ? value : null;
}

// The host of an origin string, or null when it is not a valid URL.
export function hostOfOrigin(origin: string): string | null {
    try {
        return new URL(origin).hostname;
    } catch {
        return null;
    }
}

// True when the RP ID is a parent of the origin's host, so the passkey works on more sites (11.2).
export function isParentDomain(rpId: string, origin: string): boolean {
    const host = hostOfOrigin(origin);
    return host !== null && host !== rpId;
}

// A candidate's creation date for display, or "" when the value is not a date.
export function formatCreatedAt(createdAt: string): string {
    const date = new Date(createdAt);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
}
