import { describe, expect, it } from "vitest";
import { advance, isTerminal, PasskeyState, type PasskeyRequest } from "../../background/passkeys/PasskeyRequest";

const fresh = (state: PasskeyState): { state: PasskeyState } => ({ state });

const ALL_STATES: PasskeyState[] = [
    PasskeyState.Preparing,
    PasskeyState.AwaitingUser,
    PasskeyState.Approved,
    PasskeyState.Signing,
    PasskeyState.Completed,
    PasskeyState.Failed,
    PasskeyState.Aborted,
    PasskeyState.FellThrough
];

describe("request state machine (SI-24, 9.1)", () => {
    it("SI-24: the normal path preparing -> awaitingUser -> approved -> signing -> completed moves forward", () => {
        const req = fresh(PasskeyState.Preparing);
        expect(advance(req, PasskeyState.Preparing, PasskeyState.AwaitingUser)).toBe(true);
        expect(advance(req, PasskeyState.AwaitingUser, PasskeyState.Approved)).toBe(true);
        expect(advance(req, PasskeyState.Approved, PasskeyState.Signing)).toBe(true);
        expect(advance(req, PasskeyState.Signing, PasskeyState.Completed)).toBe(true);
        expect(req.state).toBe(PasskeyState.Completed);
    });

    it("SI-24: a second approval is a no-op (approved and signing cannot be entered twice)", () => {
        const req = fresh(PasskeyState.AwaitingUser);
        expect(advance(req, PasskeyState.AwaitingUser, PasskeyState.Approved)).toBe(true);
        expect(advance(req, PasskeyState.AwaitingUser, PasskeyState.Approved)).toBe(false);
        expect(req.state).toBe(PasskeyState.Approved);
    });

    it("SI-24: moving from a state the request is not in changes nothing", () => {
        const req = fresh(PasskeyState.Signing);
        expect(advance(req, PasskeyState.Preparing, PasskeyState.AwaitingUser)).toBe(false);
        expect(req.state).toBe(PasskeyState.Signing);
    });

    it("SI-24: a move the table does not allow is refused (no backwards moves, no skipping approval)", () => {
        const req = fresh(PasskeyState.Preparing);
        expect(advance(req, PasskeyState.Preparing, PasskeyState.Completed)).toBe(false);
        expect(advance(req, PasskeyState.Preparing, PasskeyState.Signing)).toBe(false);
        const back = fresh(PasskeyState.AwaitingUser);
        expect(advance(back, PasskeyState.AwaitingUser, PasskeyState.Preparing)).toBe(false);
    });

    it("SI-24: terminal states never move again", () => {
        for (const terminal of [PasskeyState.Completed, PasskeyState.Aborted, PasskeyState.FellThrough]) {
            const req = fresh(terminal);
            expect(isTerminal(terminal)).toBe(true);
            for (const to of ALL_STATES) {
                expect(advance(req, terminal, to)).toBe(false);
            }
        }
    });

    it("failed is not terminal (the user still chooses), and can only end aborted or fell through", () => {
        expect(isTerminal(PasskeyState.Failed)).toBe(false);
        const req = fresh(PasskeyState.Failed);
        expect(advance(req, PasskeyState.Failed, PasskeyState.Completed)).toBe(false);
        expect(advance(req, PasskeyState.Failed, PasskeyState.Aborted)).toBe(true);
    });

    it("9.1: a request record type accepts the documented fields (compile-time check through a value)", () => {
        const record: Partial<PasskeyRequest> = { state: PasskeyState.Preparing, rendered: false, armedAt: null };
        expect(record.state).toBe("preparing");
    });
});
