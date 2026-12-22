import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { clickButton } from "../harness/popupDriver";
import {
    consentWindowCount,
    createSpec,
    setPasskeysAutoUpgrade,
    setPasskeysEnabled,
    siteCall,
    storedPasskeysIn,
    wrapperInstalled
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { UPGRADE_ENTRY_TITLE, UPGRADE_PASSWORD, UPGRADE_USER_NAME, upgradeVault } from "../mock/fixtures";

// F4 (PASSKEYS_V2 4.4): a site's conditional create adds a passkey to the entry Kee just filled, when the setting is on.
// The sign-in page is filled by Kee first, so the sign-in flow knows the entry. The mock is the server: it records the
// CreatePasskey call and stores the passkey. Nothing is shown to the user except the popup notice with Undo.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const ENTRY_UUID = "dXBncmFkZS1lbnRyeS0wMDE=";

async function popupText(popup: Page): Promise<string> {
    return popup.evaluate(() => document.body.innerText);
}

async function fieldValue(page: Page, selector: string): Promise<string | null> {
    return page.$eval(selector, el => (el as HTMLInputElement).value).catch(() => null);
}

describe.skipIf(!browserAvailable())("F4: automatic passkey upgrade on a sign-in", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;

    const nextHost = () => `u${++hostSeq}.localhost`;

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

    // Opens the sign-in form on the host and waits until Kee has filled it from the entry for that origin.
    async function openFilledLogin(host: string): Promise<Page> {
        const page = await session.openUrl(`${site.origin(host)}/login`);
        await page.bringToFront();
        await waitFor(() => wrapperInstalled(page), { description: "Kee's passkey wrapper on the sign-in form" });
        await waitFor(async () => (await fieldValue(page, "#user")) === UPGRADE_USER_NAME, {
            description: "Kee to fill the sign-in form"
        });
        return page;
    }

    // The site's create call, made as a conditional create with the given user name for the account.
    function upgradeSpec(host: string, userName: string = UPGRADE_USER_NAME, extra: Record<string, unknown> = {}) {
        const spec = createSpec(host);
        return { ...spec, user: { ...spec.user, name: userName }, mediation: "conditional", ...extra };
    }

    it("with the setting on: the site adds a passkey to the filled entry with no consent window, and Undo in the popup removes it", async () => {
        const host = nextHost();
        await session.connectVault({ features: PASSKEY_FEATURES, databases: upgradeVault(site.origin(host)) });
        await setPasskeysEnabled(session, true);
        await setPasskeysAutoUpgrade(session, true);
        const page = await openFilledLogin(host);

        const created = await siteCall(page, "runCreate", upgradeSpec(host));
        expect(created.resolved).toBe(true);
        // The page's own check passed, including UP unset for the conditional create.
        expect(created.reasons).toEqual([]);
        expect(created.ok).toBe(true);
        expect(consentWindowCount(session)).toBe(0);

        // The server was asked to add the passkey to the filled entry, as a conditional create.
        const [call] = session.mock.callsTo("CreatePasskey");
        expect(call.params).toMatchObject([{ mediation: "conditional", existingEntryUuid: ENTRY_UUID, dbFileName: "personal.kdbx", rpId: host }]);
        expect(storedPasskeysIn(session)).toHaveLength(1);
        const entry = () => session.mock.databases[0].entries.find(e => e.title === UPGRADE_ENTRY_TITLE);
        expect(entry()?.authenticationMethods).toEqual(expect.arrayContaining(["passkey"]));
        expect(entry()?.fields.some(f => f.valuePath === "Password" && f.storedValue === UPGRADE_PASSWORD)).toBe(true);

        // The popup says what happened, once, with Undo.
        const popup = await session.openPopup();
        await waitFor(async () => (await popupText(popup)).includes(`Kee added a passkey for ${host} to '${UPGRADE_ENTRY_TITLE}'.`), {
            description: "the popup notice of the upgrade"
        });
        await clickButton(popup, "Undo");
        await waitFor(async () => (await popupText(popup)).includes("The passkey was removed."), {
            description: "the removal confirmation"
        });

        // Undo removed only the passkey, and the password is still there.
        const [removal] = session.mock.callsTo("RemovePasskey");
        expect(removal.params).toMatchObject([{ mode: "passkey", dbFileName: "personal.kdbx", entryUuid: ENTRY_UUID }]);
        expect(storedPasskeysIn(session)).toHaveLength(0);
        expect(entry()?.authenticationMethods).toEqual(["password"]);
        expect(entry()?.fields.some(f => f.valuePath === "Password" && f.storedValue === UPGRADE_PASSWORD)).toBe(true);

        // The notice is handed out once: a popup opened later does not show it again.
        const again = await session.openPopup();
        await quietWindow(1000);
        expect(await popupText(again)).not.toContain("Kee added a passkey");
    });

    it("with the setting off: the conditional create falls through, and no passkey is added", async () => {
        const host = nextHost();
        await session.connectVault({ features: PASSKEY_FEATURES, databases: upgradeVault(site.origin(host)) });
        await setPasskeysEnabled(session, true);
        // The stored configuration outlives a test, so the off state is written explicitly.
        await setPasskeysAutoUpgrade(session, false);
        const page = await openFilledLogin(host);

        await siteCall(page, "runCreate", upgradeSpec(host, UPGRADE_USER_NAME, { abortAfterMs: 4000 }));
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
        expect(storedPasskeysIn(session)).toHaveLength(0);
        expect(consentWindowCount(session)).toBe(0);
    });

    it("with the setting on, a page for another account is refused with NotAllowedError and nothing is stored", async () => {
        const host = nextHost();
        await session.connectVault({ features: PASSKEY_FEATURES, databases: upgradeVault(site.origin(host)) });
        await setPasskeysEnabled(session, true);
        await setPasskeysAutoUpgrade(session, true);
        const page = await openFilledLogin(host);

        const created = await siteCall(page, "runCreate", upgradeSpec(host, "bob@example.test"));
        expect(created.resolved).toBe(false);
        expect(created.name).toBe("NotAllowedError");
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
        expect(storedPasskeysIn(session)).toHaveLength(0);
        expect(consentWindowCount(session)).toBe(0);
    });
});
