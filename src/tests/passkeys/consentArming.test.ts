import { describe, expect, it } from "vitest";
import {
    ARMING_DISPLAY_MS,
    approvalAllowed,
    armingTransition,
    initialChoice,
    INITIAL_ARMING,
    nextArmingState,
    type ArmingEvent,
    type ArmingState
} from "../../dialogs/passkeyConsentState";
import type { SessionPhase } from "../../dialogs/passkeyConsentState";

const VISIBLE: ArmingEvent = { type: "visibleAndFocused" };
const HIDDEN: ArmingEvent = { type: "hiddenOrBlurred" };
const TICK: ArmingEvent = { type: "tick" };

// Runs a list of [event, now] pairs from the initial state and returns the state after each step.
function run(steps: Array<[ArmingEvent, number]>): ArmingState[] {
    let state: ArmingState = INITIAL_ARMING;
    return steps.map(([event, now]) => {
        state = nextArmingState(state, event, now);
        return state;
    });
}

describe("nextArmingState (F-01, 11.3 clause 2)", () => {
    it("F-01: the display delay is 750 ms", () => {
        expect(ARMING_DISPLAY_MS).toBe(750);
    });

    it("F-01: starts unarmed with no start time", () => {
        expect(INITIAL_ARMING).toEqual({ since: null, armed: false });
    });

    // Each row: the event sequence, and the expected state after each step.
    const table: Array<{ name: string; steps: Array<[ArmingEvent, number]>; expected: Array<Partial<ArmingState>> }> = [
        {
            name: "visible and focused at 0, not armed at 749, armed at 750",
            steps: [
                [VISIBLE, 0],
                [TICK, 749],
                [TICK, 750]
            ],
            expected: [
                { since: 0, armed: false },
                { since: 0, armed: false },
                { since: 0, armed: true }
            ]
        },
        {
            name: "a late tick still arms once the time has passed",
            steps: [
                [VISIBLE, 100],
                [TICK, 5000]
            ],
            expected: [{ since: 100, armed: false }, { since: 100, armed: true }]
        },
        {
            name: "a blur while armed disarms and clears the start time",
            steps: [
                [VISIBLE, 0],
                [TICK, 800],
                [HIDDEN, 900]
            ],
            expected: [{ since: 0 }, { armed: true }, { since: null, armed: false }]
        },
        {
            name: "after a blur the count restarts from the next focus",
            steps: [
                [VISIBLE, 0],
                [HIDDEN, 100],
                [VISIBLE, 2000],
                [TICK, 2749],
                [TICK, 2750]
            ],
            expected: [{}, { since: null, armed: false }, { since: 2000, armed: false }, { armed: false }, { since: 2000, armed: true }]
        },
        {
            name: "repeated focus events do not restart the count",
            steps: [
                [VISIBLE, 0],
                [VISIBLE, 400],
                [VISIBLE, 700],
                [TICK, 750]
            ],
            expected: [{ since: 0 }, { since: 0 }, { since: 0 }, { since: 0, armed: true }]
        },
        {
            name: "ticks while never visible and focused keep it unarmed",
            steps: [
                [TICK, 0],
                [TICK, 10000]
            ],
            expected: [{ since: null, armed: false }, { since: null, armed: false }]
        },
        {
            name: "a blur before the delay means no arming at all",
            steps: [
                [VISIBLE, 0],
                [HIDDEN, 749],
                [TICK, 2000]
            ],
            expected: [{ since: 0 }, { since: null, armed: false }, { since: null, armed: false }]
        }
    ];

    for (const row of table) {
        it(`F-01: ${row.name}`, () => {
            const states = run(row.steps);
            row.expected.forEach((want, i) => {
                expect(states[i]).toMatchObject(want);
            });
        });
    }

    it("is pure: the same input gives the same output and the input is not changed", () => {
        const state: ArmingState = Object.freeze({ since: 0, armed: false });
        const first = nextArmingState(state, TICK, 750);
        const second = nextArmingState(state, TICK, 750);
        expect(first).toEqual(second);
        expect(state).toEqual({ since: 0, armed: false });
    });
});

describe("armingTransition (what the dialog reports)", () => {
    it("reports armed only on the unarmed to armed edge", () => {
        expect(armingTransition({ since: 0, armed: false }, { since: 0, armed: true })).toBe("armed");
        expect(armingTransition({ since: 0, armed: true }, { since: 0, armed: true })).toBeNull();
    });

    it("reports disarmed only on the armed to unarmed edge", () => {
        expect(armingTransition({ since: 0, armed: true }, INITIAL_ARMING)).toBe("disarmed");
        expect(armingTransition(INITIAL_ARMING, INITIAL_ARMING)).toBeNull();
    });
});

describe("approvalAllowed (F-01: the primary button)", () => {
    const base: { armed: boolean; phase: SessionPhase; excluded: boolean; choice: number | null } = {
        armed: true,
        phase: "ready",
        excluded: false,
        choice: 0
    };
    const rows: Array<[string, Partial<typeof base>, boolean]> = [
        ["armed, ready, choice made", {}, true],
        ["not armed", { armed: false }, false],
        ["ready but no choice", { choice: null }, false],
        ["excluded needs no choice", { excluded: true, choice: null }, true],
        ["excluded but not armed", { excluded: true, choice: null, armed: false }, false],
        ["still connecting", { phase: "connecting" }, false],
        ["signing", { phase: "signing" }, false],
        ["error phase", { phase: "error" }, false],
        ["closed", { phase: "closed" }, false]
    ];
    for (const [name, change, want] of rows) {
        it(`F-01: ${name} gives ${want}`, () => {
            expect(approvalAllowed({ ...base, ...change })).toBe(want);
        });
    }
});

describe("initialChoice", () => {
    it("pre-selects only a single candidate or database", () => {
        expect(initialChoice(0)).toBeNull();
        expect(initialChoice(1)).toBe(0);
        expect(initialChoice(2)).toBeNull();
    });
});
