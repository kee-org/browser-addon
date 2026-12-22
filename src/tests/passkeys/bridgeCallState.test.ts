import { describe, expect, it } from "vitest";
import { createCallTable } from "../../passkeys/bridge/callState";

// WP5 bridge claim protocol (PASSKEYS_PLAN 9.6, F-05, F-13): one row per transition of the table.
const DEADLINE = 2800;

describe("bridge call state (9.6)", () => {
    it("F-05: a claim inside the deadline moves waiting to kee and is claimed", () => {
        const t = createCallTable();
        expect(t.begin(1, 0, DEADLINE)).toBe(true);
        expect(t.claim(1, 100)).toBe("claimed");
    });

    it("F-05: claim after the deadline is refused and no window can be created", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.claim(1, DEADLINE)).toBe("refused");
    });

    it("F-05: a deadline while waiting falls through once and the call is gone", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.onDeadline(1)).toBe(true);
        expect(t.onDeadline(1)).toBe(false);
        expect(t.claim(1, 10)).toBe("refused");
    });

    it("F-05: a deadline after the call was claimed does nothing", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        t.claim(1, 1);
        expect(t.onDeadline(1)).toBe(false);
    });

    it("MAIN abort while waiting falls through (bridge informs background); while kee it rejects", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.onMainAbort(1)).toBe("abort-waiting");
        t.begin(2, 0, DEADLINE);
        t.claim(2, 1);
        expect(t.onMainAbort(2)).toBe("abort-claimed");
        expect(t.onMainAbort(2)).toBe("none");
    });

    it("background fallthrough is accepted while waiting and once after a claim (F-13 refocus)", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.bgFallthrough(1)).toBe(true);
        t.begin(2, 0, DEADLINE);
        t.claim(2, 1);
        expect(t.bgFallthrough(2)).toBe(true);
        expect(t.bgFallthrough(2)).toBe(false);
    });

    it("a background result is forwarded only for a claimed call, and only once", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.bgResult(1)).toBe(false);
        t.claim(1, 1);
        expect(t.bgResult(1)).toBe(true);
        expect(t.bgResult(1)).toBe(false);
    });

    it("a late result after the call fell through is dropped", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        t.onDeadline(1);
        expect(t.bgResult(1)).toBe(false);
        expect(t.bgReject(1)).toBe(false);
    });

    it("a background reject is forwarded only for a claimed call", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        expect(t.bgReject(1)).toBe(false);
        t.claim(1, 1);
        expect(t.bgReject(1)).toBe(true);
    });

    it("a reused callId while the first call is active is refused", () => {
        const t = createCallTable();
        expect(t.begin(7, 0, DEADLINE)).toBe(true);
        expect(t.begin(7, 5, DEADLINE)).toBe(false);
    });

    it("a bridge disconnect fails waiting calls with fallthrough and claimed calls with NotAllowedError", () => {
        const t = createCallTable();
        t.begin(1, 0, DEADLINE);
        t.begin(2, 0, DEADLINE);
        t.claim(2, 1);
        const outcomes = t.disconnect().sort((a, b) => a.callId - b.callId);
        expect(outcomes).toEqual([
            { callId: 1, outcome: "fallthrough" },
            { callId: 2, outcome: "reject" }
        ]);
        expect(t.claim(2, 2)).toBe("refused");
    });

    it("F3: a conditional call is never refused for time and its deadline never fires", () => {
        const t = createCallTable();
        expect(t.begin(1, 0, DEADLINE, true)).toBe(true);
        expect(t.onDeadline(1)).toBe(false);
        expect(t.claim(1, DEADLINE * 1000)).toBe("claimed");
        expect(t.bgResult(1)).toBe(true);
    });

    it("F3: a conditional call waiting for longer than the deadline can still be aborted by MAIN", () => {
        const t = createCallTable();
        t.begin(2, 0, DEADLINE, true);
        expect(t.onDeadline(2)).toBe(false);
        expect(t.onMainAbort(2)).toBe("abort-waiting");
    });
});
