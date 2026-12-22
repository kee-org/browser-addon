import { readFileSync } from "fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { ConsentWindow, createSpec, openSiteOn, setPasskeysEnabled, siteCall } from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// PASSKEYS_PLAN 16.3 scenario 12: the consent window in German. Its own browser, in German.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];

describe.skipIf(!browserAvailable())("passkeys: the consent window in German (16.3 scenario 12)", () => {
    let session: E2ESession;
    let site: PasskeySite;

    beforeAll(async () => {
        session = await E2ESession.start({ lang: "de" });
        site = await startPasskeySite();
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
    }, 120000);

    afterAll(async () => {
        await site?.close();
        await session?.close();
    });

    // Known gap. The passkey_* strings exist only in en (the other locales come from Transifex, and
    // CLAUDE.md forbids editing them by hand), so the German dialog falls back to English. This test passes
    // while that is the case; change it to a plain test once the German strings are synced.
    it.fails("TODO(16.3 scenario 12): the consent window shows its German heading when the browser is in German (no de passkey_* strings yet)", async () => {
        const de = JSON.parse(readFileSync(new URL("../../_locales/de/messages.json", import.meta.url), "utf8"));
        const expected = de.passkey_consent_heading_create?.message;
        expect(expected, "a German passkey_consent_heading_create").toBeTypeOf("string");

        const host = "de.localhost";
        const page = await openSiteOn(session, site, host);
        const pending = siteCall(page, "runCreate", createSpec(host));
        const consent = await ConsentWindow.next(session);
        await waitFor(async () => (await consent.text()).length > 0, { description: "the German consent window to render" });
        expect(await consent.text()).toContain(expected as string);
        await consent.cancel();
        await pending;
    });
});
