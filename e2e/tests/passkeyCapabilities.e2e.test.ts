import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { openPlainSiteOn, openSiteOn, setPasskeysEnabled, siteCapabilityRecord } from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// F8: getClientCapabilities. With passkeys on, the six members Kee implements read true and every other member is the
// browser's own answer. With passkeys off, the page gets the browser's record unchanged.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const KEE_MEMBERS = [
    "passkeyPlatformAuthenticator",
    "conditionalGet",
    "conditionalCreate",
    "signalUnknownCredential",
    "signalAllAcceptedCredentials",
    "signalCurrentUserDetails"
];

describe.skipIf(!browserAvailable())("passkeys: capability reporting (F8)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;
    const nextHost = () => `capability${++hostSeq}.localhost`;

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

    it("F8: with passkeys on, the six Kee members are true and the rest is the browser's own record; with passkeys off, the browser's record is unchanged", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });

        await setPasskeysEnabled(session, false);
        const native = await siteCapabilityRecord(await openPlainSiteOn(session, site, nextHost()));
        expect(native.supported).toBe(true);
        expect(native.rejected).toBeUndefined();

        await setPasskeysEnabled(session, true);
        const patched = await siteCapabilityRecord(await openSiteOn(session, site, nextHost()));
        expect(patched.supported).toBe(true);
        const expected: Record<string, unknown> = { ...native.record };
        for (const member of KEE_MEMBERS) expected[member] = true;
        expect(patched.record).toEqual(expected);
        expect(patched.record?.userVerifyingPlatformAuthenticator).toBe(native.record?.userVerifyingPlatformAuthenticator);
    });
});
