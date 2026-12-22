import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow } from "../harness/waitFor";
import {
    VirtualAuthenticator,
    consentWindowCount,
    createSpec,
    openSiteOn,
    passkeyRpcsSince,
    setPasskeysEnabled,
    siteCall,
    wrapperInstalled
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// PASSKEYS_PLAN 16.3 scenario 11: the extension is reloaded while a page with the wrapper is open. The
// wrapper stays on the page, but its bridge lives in the extension's isolated world, which is gone, so the
// next call gets no answer from the ping and falls through to the browser. Its own file: it reloads the
// extension, which the other suites must not share.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];

describe.skipIf(!browserAvailable())("passkeys: a page whose extension was reloaded (16.3 scenario 11)", () => {
    let session: E2ESession;
    let site: PasskeySite;

    beforeAll(async () => {
        session = await E2ESession.start();
        site = await startPasskeySite();
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
    }, 120000);

    afterAll(async () => {
        await site?.close();
        await session?.close();
    });

    it("16.3 scenario 11: after a reload, the page's next call falls through to the browser promptly", async () => {
        const host = "stale.localhost";
        const page = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);

        await session.serviceWorkerEval("setTimeout(() => chrome.runtime.reload(), 0), true");
        await quietWindow(1500);
        // The wrapper is still on the page: nothing removed it, only its extension went.
        expect(await wrapperInstalled(page)).toBe(true);

        const started = Date.now();
        const result = await siteCall(page, "runCreate", createSpec(host));
        const elapsed = Date.now() - started;

        expect(result).toMatchObject({ resolved: true, name: null, type: "public-key" });
        // The ping gives up after 150 ms; the rest is the browser's own create.
        expect(elapsed).toBeLessThan(2000);
        expect(consentWindowCount(session)).toBe(0);
        expect(passkeyRpcsSince(session, 0)).toEqual([]);
        expect(await auth.count()).toBe(1);
    });
});
