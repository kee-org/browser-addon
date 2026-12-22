import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import {
    ConsentWindow,
    VirtualAuthenticator,
    base64url,
    consentWindowCount,
    createPasskeyVia,
    getSpec,
    openPlainSiteOn,
    openSiteOn,
    passkeyRpcsSince,
    setPasskeysEnabled,
    siteCall,
    siteSignal,
    siteSignalSupport,
    storedPasskeysIn
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// F6: the WebAuthn Signal API. The page's three static signal methods reach Kee as SignalPasskeys calls (the
// mock records them and applies the server's effects), and the page itself sees the browser's own results.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const SIGNAL_CALLS_SETTLE_MS = 300;

describe.skipIf(!browserAvailable())("passkeys: WebAuthn signals (F6)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;
    const nextHost = () => `signal${++hostSeq}.localhost`;

    beforeAll(async () => {
        session = await E2ESession.start();
        site = await startPasskeySite();
    }, 120000);

    afterAll(async () => {
        await site?.close();
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    // The one passkey of the mock vault (the test creates it through the consent window).
    function onlyPasskey() {
        const [entry] = storedPasskeysIn(session);
        if (!entry?.passkey) throw new Error("no stored passkey in the mock vault");
        return entry.passkey;
    }

    it("the browser provides the three static signal methods on the test site", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        const page = await openPlainSiteOn(session, site, nextHost());
        expect(await siteSignalSupport(page)).toEqual([true, true, true]);
    });

    it("signalUnknownCredential hides a Kee passkey, and the next sign-in with it falls through to the browser", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        await VirtualAuthenticator.attach(page);
        const rawId = await createPasskeyVia(session, page, host);

        const result = await siteSignal(page, "signalUnknownCredential", { rpId: host, credentialId: rawId });
        expect(result).toEqual({ resolved: true, isUndefined: true });
        await waitFor(() => onlyPasskey().unknownToSite === true, { description: "the mock to hide the passkey" });

        const signals = session.mock.callsTo("SignalPasskeys");
        expect(signals).toHaveLength(1);
        expect(signals[0].params).toMatchObject([{ kind: "unknownCredential", rpId: host, credentialId: rawId }]);

        // The passkey is hidden, so the sign-in reaches the browser's own answer with no consent window.
        const start = session.mock.methodsCalled().length;
        await siteCall(page, "runGet", { ...getSpec(rawId, host), abortAfterMs: 5000 });
        expect(consentWindowCount(session)).toBe(0);
        expect(passkeyRpcsSince(session, start)).toEqual(["FindPasskeys"]);
    });

    it("signalAllAcceptedCredentials hides a passkey that is not in the accepted list, and shows it again when it is", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        await VirtualAuthenticator.attach(page);
        const rawId = await createPasskeyVia(session, page, host);
        const userId = base64url(onlyPasskey().userHandle);

        expect(await siteSignal(page, "signalAllAcceptedCredentials", { rpId: host, userId, allAcceptedCredentialIds: [] })).toEqual({
            resolved: true,
            isUndefined: true
        });
        await waitFor(() => onlyPasskey().unknownToSite === true, { description: "the passkey to be hidden" });

        expect(await siteSignal(page, "signalAllAcceptedCredentials", { rpId: host, userId, allAcceptedCredentialIds: [rawId] })).toEqual({
            resolved: true,
            isUndefined: true
        });
        await waitFor(() => onlyPasskey().unknownToSite === false, { description: "the passkey to be shown again" });
        expect(session.mock.callsTo("SignalPasskeys").map(c => (c.params as any[])[0].kind)).toEqual([
            "allAcceptedCredentials",
            "allAcceptedCredentials"
        ]);
    });

    it("signalCurrentUserDetails changes the user name, which the next consent window shows", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        await VirtualAuthenticator.attach(page);
        const rawId = await createPasskeyVia(session, page, host);
        const userId = base64url(onlyPasskey().userHandle);

        expect(await siteSignal(page, "signalCurrentUserDetails", { rpId: host, userId, name: "bob@example.test", displayName: "Bob" })).toEqual({
            resolved: true,
            isUndefined: true
        });
        await waitFor(() => onlyPasskey().userName === "bob@example.test", { description: "the stored user name to change" });

        const pending = siteCall(page, "runGet", getSpec(rawId, host));
        const consent = await ConsentWindow.next(session);
        await consent.waitForText("bob@example.test");
        await consent.approve();
        const got = await pending;
        expect(got).toMatchObject({ resolved: true, ok: true });
    });

    it("the page sees the browser's own results: undefined for a call Kee handles, and the browser's TypeError for bad arguments", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const bad = await siteSignal(page, "signalUnknownCredential", { rpId: host });
        expect(bad).toEqual({ resolved: false, name: "TypeError" });
        expect(await siteSignal(page, "signalUnknownCredential", { rpId: host, credentialId: base64url(Buffer.alloc(16, 1)) })).toEqual({
            resolved: true,
            isUndefined: true
        });
        await new Promise(resolve => setTimeout(resolve, SIGNAL_CALLS_SETTLE_MS));
        // Only the well-formed call reached the server, and the malformed one never did.
        expect(session.mock.callsTo("SignalPasskeys")).toHaveLength(1);
    });

    it("with the setting off, the signal still resolves undefined and no SignalPasskeys call is sent", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, false);
        const host = nextHost();
        const page = await openPlainSiteOn(session, site, host);
        expect(await siteSignal(page, "signalUnknownCredential", { rpId: host, credentialId: base64url(Buffer.alloc(16, 2)) })).toEqual({
            resolved: true,
            isUndefined: true
        });
        await new Promise(resolve => setTimeout(resolve, SIGNAL_CALLS_SETTLE_MS));
        expect(session.mock.callsTo("SignalPasskeys")).toHaveLength(0);
    });
});
