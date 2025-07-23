import { describe, expect, it } from "vitest";
import { ARMING_MS, approvalGateFailure } from "../../background/passkeys/approvalGates";
import { isConsentWindowSender } from "../../background/passkeys/dialogPort";
import { PasskeyState } from "../../background/passkeys/PasskeyRequest";

const PAGE = "chrome-extension://keeid/dist/dialogs/passkeyConsent.html";
const expected = { runtimeId: "keeid", windowId: 42, pageUrl: PAGE };
const goodSender = { id: "keeid", url: `${PAGE}#t=abc`, frameId: 0, tab: { windowId: 42 } };

describe("isConsentWindowSender (SI-7, F-01)", () => {
    it("SI-7: accepts the request's own window, top frame, exact URL (fragment ignored)", () => {
        expect(isConsentWindowSender(goodSender, expected)).toBe(true);
    });

    it("SI-7: a different window id is rejected", () => {
        expect(isConsentWindowSender({ ...goodSender, tab: { windowId: 43 } }, expected)).toBe(false);
    });

    it("SI-7: a sender with no window id is rejected when the request has none either", () => {
        expect(isConsentWindowSender({ ...goodSender, tab: {} }, { ...expected, windowId: null })).toBe(false);
    });

    it("SI-7: a subframe of the consent page is rejected", () => {
        expect(isConsentWindowSender({ ...goodSender, frameId: 1 }, expected)).toBe(false);
    });

    it("SI-7: another extension is rejected", () => {
        expect(isConsentWindowSender({ ...goodSender, id: "other" }, expected)).toBe(false);
    });

    it("SI-7: another extension page URL, a web page or a different path is rejected", () => {
        expect(isConsentWindowSender({ ...goodSender, url: "chrome-extension://keeid/dist/popup/index.html#t=abc" }, expected)).toBe(false);
        expect(isConsentWindowSender({ ...goodSender, url: "https://login.example.com/dist/dialogs/passkeyConsent.html" }, expected)).toBe(false);
        expect(isConsentWindowSender({ ...goodSender, url: `${PAGE}/../x` }, expected)).toBe(false);
    });

    it("SI-7: a missing sender or URL is rejected", () => {
        expect(isConsentWindowSender(undefined, expected)).toBe(false);
        expect(isConsentWindowSender({ ...goodSender, url: undefined }, expected)).toBe(false);
    });
});

const approvable = {
    state: PasskeyState.AwaitingUser,
    boundPortIsSender: true,
    senderIsConsentWindow: true,
    trusted: true,
    focused: true,
    armedAt: 1000,
    now: 1000 + ARMING_MS,
    bridgeConnected: true
};

describe("approvalGateFailure (SI-7, F-01): every clause on its own", () => {
    it("SI-7: an approval that satisfies every clause is honoured", () => {
        expect(approvalGateFailure(approvable)).toBeNull();
    });

    it("SI-7: the request must be awaiting the user", () => {
        for (const state of [PasskeyState.Preparing, PasskeyState.Approved, PasskeyState.Signing, PasskeyState.Failed, PasskeyState.Completed]) {
            expect(approvalGateFailure({ ...approvable, state })).toBe("state");
        }
    });

    it("SI-7: the approval must come from the port that presented the token", () => {
        expect(approvalGateFailure({ ...approvable, boundPortIsSender: false })).toBe("unbound-port");
    });

    it("SI-7: the sender must be the request's consent window", () => {
        expect(approvalGateFailure({ ...approvable, senderIsConsentWindow: false })).toBe("sender");
    });

    it("SI-7: an untrusted (script-generated) event is ignored", () => {
        expect(approvalGateFailure({ ...approvable, trusted: false })).toBe("untrusted");
    });

    it("SI-7: an unfocused dialog is ignored", () => {
        expect(approvalGateFailure({ ...approvable, focused: false })).toBe("unfocused");
    });

    it("SI-7: a dialog that never reported armed is ignored", () => {
        expect(approvalGateFailure({ ...approvable, armedAt: null })).toBe("not-armed");
    });

    it("SI-7: armed less than 750 ms ago is ignored, exactly 750 ms is accepted", () => {
        expect(approvalGateFailure({ ...approvable, now: 1000 + ARMING_MS - 1 })).toBe("armed-too-recently");
        expect(approvalGateFailure({ ...approvable, now: 1000 + ARMING_MS })).toBeNull();
    });

    it("SI-7: the bridge for the request must still be connected", () => {
        expect(approvalGateFailure({ ...approvable, bridgeConnected: false })).toBe("bridge-gone");
    });

    it("9.3: ARMING_MS is 750", () => {
        expect(ARMING_MS).toBe(750);
    });
});
