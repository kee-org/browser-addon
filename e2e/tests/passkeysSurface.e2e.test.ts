import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { ConsentWindow, consentWindowCount, createSpec, openSiteOn, setPasskeysEnabled, siteCall } from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// PASSKEYS_V2 4.1: the consent page is shown in the toolbar popup of the tab that asked, and that tab's popup is
// the default again once the request is over. The popup is what the browser shows here, so the fallback window is
// not reached by these tests; the unit tests (consentSurface.test.ts) cover it.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const CREATE_HEADING = "Save a passkey in Kee";
// The toolbar popup that a tab gets when Kee has not overridden it (manifest default_popup).
const DEFAULT_POPUP = /dist\/popup\/index\.html$/;

describe.skipIf(!browserAvailable())("passkeys: consent surface (PASSKEYS_V2 4.1)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;

    const nextHost = () => `surface${++hostSeq}.localhost`;

    beforeAll(async () => {
        session = await E2ESession.start();
        site = await startPasskeySite();
    }, 120000);

    afterAll(async () => {
        await site?.close();
        await session?.close();
    });

    beforeEach(async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
    });

    afterEach(async () => {
        await session.endTest();
    });

    it("the consent page is the tab's toolbar popup (openPopup resolved, no window of its own), and the tab's popup is the default again afterwards", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const tabId = await session.tabIdOf(page);
        const before = (await session.openPopupOutcome()).openPopup.length;
        const popupOf = () =>
            session.serviceWorkerEval<string>(`chrome.action.getPopup({ tabId: ${tabId} }).then(p => p ?? "")`);

        const pending = siteCall(page, "runCreate", createSpec(host));
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);

        expect(await consent.isToolbarPopup()).toBe(true);
        const outcome = await session.openPopupOutcome();
        expect(outcome.openPopup.slice(before)).toEqual(["called", "resolved"]);
        // The override is taken down as soon as the consent page is up, so this tab's own button never opens it again.
        expect(await popupOf()).toMatch(DEFAULT_POPUP);

        await consent.cancel();
        expect(await pending).toMatchObject({ resolved: false, name: "NotAllowedError" });
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent popup to close after Cancel" });
        await waitFor(async () => DEFAULT_POPUP.test(await popupOf()), {
            description: "the tab's toolbar popup to be the default again"
        });
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
    });
});
