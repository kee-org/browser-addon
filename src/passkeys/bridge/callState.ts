// The bridge's per-call claim protocol (PASSKEYS_PLAN 9.6, F-05, F-13). Pure: no timers, no ports. The entry
// point calls these methods and performs whatever they say. A record exists only while a call is waiting
// (not yet claimed by Kee) or claimed (Kee owns it). Terminal outcomes delete the record, so anything that
// arrives later finds nothing and is dropped.

export interface CallTable {
    // Starts a call. False when a call with that id is still active. A conditional call (F3) has no deadline: claim is
    // never refused for time and onDeadline never fires for it.
    begin(callId: number, now: number, deadline: number, conditional?: boolean): boolean;
    // Answers a background claim: "claimed" moves the call to Kee's ownership. A conditional call (F3) may be claimed
    // again while it is claimed (the user can open the consent again after a cancel); it is refused only when gone.
    claim(callId: number, now: number): "claimed" | "refused";
    // The MAIN backstop or the bridge deadline fired while waiting. True when MAIN must get fallthrough.
    onDeadline(callId: number): boolean;
    // MAIN aborted. Says what the bridge must tell the background, if anything.
    onMainAbort(callId: number): "abort-waiting" | "abort-claimed" | "none";
    // Background fallthrough. True when MAIN must get fallthrough.
    bgFallthrough(callId: number): boolean;
    // Background pending (F3). True when the call is a live conditional call, so MAIN may be told Kee is listening.
    bgPending(callId: number): boolean;
    // Background result. True when the result may be forwarded to MAIN.
    bgResult(callId: number): boolean;
    // Background reject. True when the reject may be forwarded to MAIN.
    bgReject(callId: number): boolean;
    // The bridge port went away: every active call gets its outcome, and the table is emptied.
    disconnect(): { callId: number; outcome: "fallthrough" | "reject" }[];
}

interface Record {
    claimed: boolean;
    deadline: number;
    conditional: boolean;
}

export function createCallTable(): CallTable {
    const calls = new Map<number, Record>();

    const take = (callId: number): Record | undefined => {
        const rec = calls.get(callId);
        if (rec) calls.delete(callId);
        return rec;
    };

    return {
        begin(callId, _now, deadline, conditional = false) {
            if (calls.has(callId)) return false;
            calls.set(callId, { claimed: false, deadline: conditional ? Infinity : deadline, conditional });
            return true;
        },
        claim(callId, now) {
            const rec = calls.get(callId);
            if (!rec || now >= rec.deadline) return "refused";
            if (rec.conditional) {
                rec.claimed = true;
                return "claimed";
            }
            if (rec.claimed) return "refused";
            rec.claimed = true;
            return "claimed";
        },
        onDeadline(callId) {
            const rec = calls.get(callId);
            if (!rec || rec.claimed || rec.conditional) return false;
            calls.delete(callId);
            return true;
        },
        onMainAbort(callId) {
            const rec = take(callId);
            if (!rec) return "none";
            return rec.claimed ? "abort-claimed" : "abort-waiting";
        },
        bgFallthrough(callId) {
            return take(callId) !== undefined;
        },
        bgPending(callId) {
            return calls.get(callId)?.conditional === true;
        },
        bgResult(callId) {
            const rec = calls.get(callId);
            if (!rec || !rec.claimed) return false;
            calls.delete(callId);
            return true;
        },
        bgReject(callId) {
            const rec = calls.get(callId);
            if (!rec || !rec.claimed) return false;
            calls.delete(callId);
            return true;
        },
        disconnect() {
            const outcomes: { callId: number; outcome: "fallthrough" | "reject" }[] = [];
            calls.forEach((rec, callId) => outcomes.push({ callId, outcome: rec.claimed ? "reject" : "fallthrough" }));
            calls.clear();
            return outcomes;
        }
    };
}
