// The gates an approval from the consent window must pass before the background acts on it
// (PASSKEYS_PLAN SI-7, F-01). Pure: every input is passed in, so each clause is tested on its own.
// The sender check that feeds `senderIsConsentWindow` is in dialogPort.ts.

import { PasskeyState } from "./PasskeyRequest";

// Minimum time the dialog must have been visible and focused (its `armed` report) before approval
// is honoured (9.3).
export const ARMING_MS = 750;

export interface ApprovalFacts {
    state: PasskeyState;
    // The port that approves is the port that sent a valid hello for this request.
    boundPortIsSender: boolean;
    senderIsConsentWindow: boolean;
    trusted: boolean;
    focused: boolean;
    armedAt: number | null;
    now: number;
    bridgeConnected: boolean;
}

export type GateFailure =
    | "state"
    | "unbound-port"
    | "sender"
    | "untrusted"
    | "unfocused"
    | "not-armed"
    | "armed-too-recently"
    | "bridge-gone";

// Returns the first clause that fails, or null when the approval may be honoured (SI-7).
export function approvalGateFailure(facts: ApprovalFacts): GateFailure | null {
    if (facts.state !== PasskeyState.AwaitingUser) return "state";
    if (!facts.boundPortIsSender) return "unbound-port";
    if (!facts.senderIsConsentWindow) return "sender";
    if (!facts.trusted) return "untrusted";
    if (!facts.focused) return "unfocused";
    if (facts.armedAt === null) return "not-armed";
    if (facts.now - facts.armedAt < ARMING_MS) return "armed-too-recently";
    if (!facts.bridgeConnected) return "bridge-gone";
    return null;
}
