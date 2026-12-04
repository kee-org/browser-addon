// Sign-in flow tracker. Uses an injected clock, so no timers are needed.
import { siteKey } from "../common/sameSite";
import { describe, expect, it } from "vitest";

import {
    hintForEntries,
    SignInFlowTracker,
    SIGN_IN_FLOW_COMPLETED_GRACE_MS,
    SIGN_IN_FLOW_MAX_STEPS
} from "../background/signInFlow";
import type { FlowEntryRef, FlowHint } from "../common/signInFlowTypes";

const ENTRY_A: FlowEntryRef = { uuid: "uuid-a", dbFileName: "db1.kdbx" };
const ENTRY_B: FlowEntryRef = { uuid: "uuid-b", dbFileName: "db1.kdbx" };
const ENTRY_A_OTHER_DB: FlowEntryRef = { uuid: "uuid-a", dbFileName: "db2.kdbx" };

const SITE_A = "https://a.example.com/login";
const SITE_A_STEP2 = "https://b.example.com/login";
const SITE_OTHER = "https://other.org/signin";
const UNRELATED = "https://unrelated.net/";

const step = (url = SITE_A, formSignature = "sig", autoSubmitted = false) => ({
    url,
    formSignature,
    roles: ["username" as const],
    autoSubmitted
});

function setup() {
    let t = 0;
    const tracker = new SignInFlowTracker(() => t);
    return {
        tracker,
        advance: (ms: number) => {
            t += ms;
        },
        set: (ms: number) => {
            t = ms;
        },
        now: () => t
    };
}

describe("SignInFlowTracker: start and continue", () => {
    it("starts a flow on the first entry fill and hints the same site", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        const flow = tracker.flowFor(1);
        expect(flow).toBeDefined();
        expect(flow!.site).toBe("example.com");
        expect(flow!.entry).toMatchObject({ uuid: ENTRY_A.uuid, origin: "filled" });
        expect(tracker.hintFor(1, SITE_A)?.entry).toEqual({
            uuid: ENTRY_A.uuid,
            dbFileName: ENTRY_A.dbFileName,
            origin: "filled"
        });
    });

    it("expires after the idle time without events", () => {
        const { tracker, advance } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        advance(10 * 60_000);
        expect(tracker.flowFor(1)).toBeDefined();
        advance(1);
        expect(tracker.flowFor(1)).toBeUndefined();
        expect(tracker.hintFor(1, SITE_A)).toBeUndefined();
    });

    it("expires after the maximum age even when continuously active", () => {
        const { tracker, advance, set } = setup();
        tracker.stepSubmitted(1, SITE_A, step());
        for (let i = 0; i < 6; i++) {
            advance(5 * 60_000);
            tracker.stepSubmitted(1, SITE_A, step());
        }
        // 30 minutes after the start the flow is still fresh.
        expect(tracker.flowFor(1)).toBeDefined();
        set(30 * 60_000 + 1);
        expect(tracker.flowFor(1)).toBeUndefined();
    });

    it("starts a new flow when an event arrives after the maximum age", () => {
        const { tracker, advance } = setup();
        tracker.stepSubmitted(1, SITE_A, step());
        for (let i = 0; i < 7; i++) {
            advance(5 * 60_000);
            tracker.stepSubmitted(1, SITE_A, step());
        }
        const flow = tracker.flowFor(1)!;
        expect(flow.startedAt).toBe(35 * 60_000);
        expect(flow.stepCount).toBe(1);
    });

    it("keeps a flow alive while events arrive within the idle time", () => {
        const { tracker, advance } = setup();
        tracker.stepSubmitted(1, SITE_A, step());
        advance(9 * 60_000);
        tracker.stepSubmitted(1, SITE_A, step());
        advance(9 * 60_000);
        expect(tracker.flowFor(1)).toBeDefined();
    });

    it("continues on the same site and adds the new site key", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step());
        tracker.stepSubmitted(1, SITE_A_STEP2, step(SITE_A_STEP2));
        const flow = tracker.flowFor(1)!;
        expect(flow.site).toBe("example.com");
        expect(flow.sites).toEqual(["example.com"]);
        expect(flow.stepCount).toBe(2);
    });

    it("restarts the flow on a cross-site event without a matching entry", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.stepSubmitted(1, SITE_A, step(), { value: "alice", origin: "filled" });
        tracker.stepSubmitted(1, SITE_OTHER, step(SITE_OTHER));
        const flow = tracker.flowFor(1)!;
        expect(flow.site).toBe("other.org");
        expect(flow.sites).toEqual(["other.org"]);
        expect(flow.entry).toBeUndefined();
        expect(flow.username).toBeUndefined();
        expect(flow.stepCount).toBe(1);
    });

    it("continues cross-site through entryFilled with the same entry", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(1, SITE_OTHER, ENTRY_A, "filled");
        const flow = tracker.flowFor(1)!;
        expect(flow.site).toBe("example.com");
        expect(flow.sites).toEqual(["example.com", "other.org"]);
        expect(flow.entry).toMatchObject({ uuid: ENTRY_A.uuid, site: "other.org" });
    });

    it("restarts cross-site through entryFilled with a different entry", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(1, SITE_OTHER, ENTRY_B, "filled");
        const flow = tracker.flowFor(1)!;
        expect(flow.site).toBe("other.org");
        expect(flow.entry).toMatchObject({ uuid: ENTRY_B.uuid });
    });

    it("ignores events from frames that are not web URLs", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, "chrome://extensions", ENTRY_A, "filled");
        tracker.stepSubmitted(1, "", step());
        expect(tracker.flowFor(1)).toBeUndefined();
    });
});

describe("SignInFlowTracker: entry origin", () => {
    it("does not replace a chosen entry with a filled one", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "chosen");
        tracker.entryFilled(1, SITE_A, ENTRY_B, "filled");
        expect(tracker.flowFor(1)!.entry).toMatchObject({ uuid: ENTRY_A.uuid, origin: "chosen" });
    });

    it("keeps chosen when the same entry is filled automatically", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "chosen");
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        expect(tracker.flowFor(1)!.entry?.origin).toBe("chosen");
    });

    it("replaces a chosen entry with another chosen entry", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "chosen");
        tracker.entryFilled(1, SITE_A, ENTRY_B, "chosen");
        expect(tracker.flowFor(1)!.entry).toMatchObject({ uuid: ENTRY_B.uuid, origin: "chosen" });
    });

    it("replaces a filled entry with a filled entry", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(1, SITE_A, ENTRY_B, "filled");
        expect(tracker.flowFor(1)!.entry).toMatchObject({ uuid: ENTRY_B.uuid });
    });
});

describe("SignInFlowTracker: username", () => {
    it("clears the flow entry when the user types a username over Kee's choice", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.stepSubmitted(1, SITE_A, step(), { value: "bob", origin: "typed" });
        const flow = tracker.flowFor(1)!;
        expect(flow.entry).toBeUndefined();
        expect(flow.username).toMatchObject({ value: "bob", origin: "typed", step: 1 });
    });

    it("keeps the flow entry when the username was filled by Kee", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.stepSubmitted(1, SITE_A, step(), { value: "alice", origin: "filled" });
        expect(tracker.flowFor(1)!.entry).toMatchObject({ uuid: ENTRY_A.uuid });
    });

    it("ignores a blank username", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step(), { value: "   ", origin: "typed" });
        expect(tracker.flowFor(1)!.username).toBeUndefined();
    });

    it("gates the username to the site where it was submitted", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.stepSubmitted(1, SITE_A, step(), { value: "alice", origin: "filled" });
        // Same flow continues cross-site through the entry.
        tracker.entryFilled(1, SITE_OTHER, ENTRY_A, "filled");

        expect(tracker.hintFor(1, SITE_A)?.username).toBe("alice");
        expect(tracker.hintFor(1, SITE_OTHER)?.username).toBeUndefined();
        expect(tracker.hintFor(1, SITE_OTHER)?.entry?.uuid).toBe(ENTRY_A.uuid);
        expect(tracker.usernameFor(1, SITE_A)).toMatchObject({ value: "alice", step: 1 });
        expect(tracker.usernameFor(1, SITE_OTHER)).toBeUndefined();
    });

    it("keeps the locator summary but never a value other than the username", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step(), {
            value: "alice",
            origin: "typed",
            locator: { id: "identifierId", type: "email", autocomplete: ["username"] }
        });
        expect(tracker.usernameFor(1, SITE_A)).toEqual({
            value: "alice",
            step: 1,
            site: siteKey(SITE_A),
            locator: { id: "identifierId", type: "email", autocomplete: ["username"] }
        });
    });
});

describe("SignInFlowTracker: hintFor", () => {
    it("returns undefined for an unrelated frame", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        expect(tracker.hintFor(1, UNRELATED)).toBeUndefined();
        expect(tracker.usernameFor(1, UNRELATED)).toBeUndefined();
    });

    it("returns undefined when there is no flow", () => {
        const { tracker } = setup();
        expect(tracker.hintFor(1, SITE_A)).toBeUndefined();
    });

    it("gives the expected step number and omits absent keys", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step());
        const hint = tracker.hintFor(1, SITE_A)!;
        expect(hint.expectedStep).toBe(2);
        expect(hint).not.toHaveProperty("entry");
        expect(hint).not.toHaveProperty("username");
        expect(hint.priorAutoSubmits).toEqual([]);
        expect(hint.autoSubmitLimitReached).toBe(false);
    });

    it("is plain JSON", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "chosen");
        tracker.stepSubmitted(1, SITE_A, step("https://a.example.com/x", "sig", true), {
            value: "alice",
            origin: "filled"
        });
        const hint = tracker.hintFor(1, SITE_A)!;
        expect(JSON.parse(JSON.stringify(hint))).toEqual(hint);
    });
});

describe("SignInFlowTracker: completion", () => {
    it("stays fresh for the grace period after completion", () => {
        const { tracker, set } = setup();
        set(0);
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.completed(1);
        set(59_000);
        expect(tracker.flowFor(1)).toBeDefined();
        set(61_000);
        expect(tracker.flowFor(1)).toBeUndefined();
    });

    it("has a 60 second grace period", () => {
        expect(SIGN_IN_FLOW_COMPLETED_GRACE_MS).toBe(60_000);
    });

    it("continues a completed flow within the grace period without clearing completedAt", () => {
        const { tracker, set } = setup();
        set(0);
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.completed(1);
        set(10_000);
        tracker.stepSubmitted(1, SITE_A, step());
        const flow = tracker.flowFor(1)!;
        expect(flow.completedAt).toBe(0);
        expect(flow.stepCount).toBe(1);
    });

    it("does nothing when completing a missing flow", () => {
        const { tracker } = setup();
        tracker.completed(1);
        expect(tracker.flowFor(1)).toBeUndefined();
    });
});

describe("SignInFlowTracker: forgetting", () => {
    it("forget removes one tab's flow", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.forget(1);
        expect(tracker.flowFor(1)).toBeUndefined();
    });

    it("tabClosed removes that tab's flow only", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(2, SITE_A, ENTRY_B, "filled");
        tracker.tabClosed(1);
        expect(tracker.flowFor(1)).toBeUndefined();
        expect(tracker.flowFor(2)).toBeDefined();
    });

    it("clearAll removes every flow", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(2, SITE_A, ENTRY_B, "filled");
        tracker.clearAll();
        expect(tracker.flowFor(1)).toBeUndefined();
        expect(tracker.flowFor(2)).toBeUndefined();
    });

    it("keeps tabs independent", () => {
        const { tracker } = setup();
        tracker.entryFilled(1, SITE_A, ENTRY_A, "filled");
        tracker.entryFilled(2, SITE_OTHER, ENTRY_B, "filled");
        expect(tracker.hintFor(1, SITE_A)?.entry?.uuid).toBe(ENTRY_A.uuid);
        expect(tracker.hintFor(2, SITE_A)).toBeUndefined();
        expect(tracker.hintFor(2, SITE_OTHER)?.entry?.uuid).toBe(ENTRY_B.uuid);
    });
});

describe("SignInFlowTracker: steps", () => {
    it("caps the stored steps but keeps counting", () => {
        const { tracker, advance } = setup();
        for (let i = 0; i < 10; i++) {
            tracker.stepSubmitted(1, SITE_A, step(SITE_A, `sig${i}`));
            advance(1000);
        }
        const flow = tracker.flowFor(1)!;
        expect(flow.steps).toHaveLength(SIGN_IN_FLOW_MAX_STEPS);
        expect(flow.steps[0].formSignature).toBe("sig2");
        expect(flow.steps[flow.steps.length - 1].formSignature).toBe("sig9");
        expect(flow.stepCount).toBe(10);
        expect(tracker.hintFor(1, SITE_A)!.expectedStep).toBe(11);
    });

    it("strips the query and fragment from the stored URL", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step("https://a.example.com/login/step?token=abc#frag"));
        expect(tracker.flowFor(1)!.steps[0].url).toBe("https://a.example.com/login/step");
    });

    it("stores an empty URL when the URL cannot be parsed", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, step("not a url"));
        expect(tracker.flowFor(1)!.steps[0].url).toBe("");
    });

    it("records the filled entry and roles on the step", () => {
        const { tracker } = setup();
        tracker.stepSubmitted(1, SITE_A, {
            url: SITE_A,
            formSignature: "password:pw:",
            roles: ["password", "other"],
            filledEntry: ENTRY_A,
            autoSubmitted: false
        });
        expect(tracker.flowFor(1)!.steps[0]).toMatchObject({
            roles: ["password", "other"],
            filledEntry: ENTRY_A,
            autoSubmitted: false
        });
    });

    it("lists auto-submits inside the repeat window only", () => {
        const { tracker, set } = setup();
        set(0);
        tracker.stepSubmitted(1, SITE_A, step(SITE_A, "sig1", true));
        set(60_000);
        expect(tracker.hintFor(1, SITE_A)!.priorAutoSubmits).toEqual([
            { formSignature: "sig1", at: 0 }
        ]);
        set(121_000);
        expect(tracker.hintFor(1, SITE_A)!.priorAutoSubmits).toEqual([]);
    });

    it("sets autoSubmitLimitReached after three auto-submits", () => {
        const { tracker, advance } = setup();
        for (let i = 0; i < 2; i++) {
            tracker.stepSubmitted(1, SITE_A, step(SITE_A, `sig${i}`, true));
            advance(1000);
        }
        expect(tracker.hintFor(1, SITE_A)!.autoSubmitLimitReached).toBe(false);
        tracker.stepSubmitted(1, SITE_A, step(SITE_A, "sig2", true));
        expect(tracker.hintFor(1, SITE_A)!.autoSubmitLimitReached).toBe(true);
    });
});

describe("hintForEntries", () => {
    const hint: FlowHint = {
        entry: { uuid: ENTRY_A.uuid, dbFileName: ENTRY_A.dbFileName, origin: "filled" },
        username: "alice",
        expectedStep: 2,
        priorAutoSubmits: [{ formSignature: "sig", at: 5 }],
        autoSubmitLimitReached: false
    };

    it("keeps the entry when uuid and database match", () => {
        const result = hintForEntries(hint, [
            { uuid: ENTRY_A.uuid, database: { fileName: ENTRY_A.dbFileName } }
        ]);
        expect(result?.entry).toEqual(hint.entry);
        expect(result?.username).toBe("alice");
    });

    it("removes the entry when the uuid matches but the database differs", () => {
        const result = hintForEntries(hint, [
            { uuid: ENTRY_A_OTHER_DB.uuid, database: { fileName: ENTRY_A_OTHER_DB.dbFileName } }
        ]);
        expect(result).not.toHaveProperty("entry");
        expect(result?.username).toBe("alice");
    });

    it("removes the entry when it is not in the list", () => {
        expect(hintForEntries(hint, [])).not.toHaveProperty("entry");
        expect(hintForEntries(hint, undefined)).not.toHaveProperty("entry");
    });

    it("returns undefined for an undefined hint", () => {
        expect(hintForEntries(undefined, [])).toBeUndefined();
    });

    it("returns a copy and does not change the original", () => {
        hintForEntries(hint, []);
        expect(hint.entry).toBeDefined();
    });
});
