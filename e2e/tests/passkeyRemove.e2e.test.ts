import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { clickButton, expandEntry } from "../harness/popupDriver";
import {
    PASSKEY_ENTRY_TITLE,
    RP_ID,
    VirtualAuthenticator,
    consentWindowCount,
    createPasskeyVia,
    getSpec,
    openSiteOn,
    passkeyRpcsSince,
    setPasskeysEnabled,
    siteCall,
    storedPasskeysIn
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault, passkeyVaultWithRecycleBin, vaultWithStoredPasskey } from "../mock/fixtures";

// F5: the popup's Passkey panel. A passkey is removed from an entry (and the sign-in on that site then falls
// through to the browser), and a passkey-only entry is moved to the recycle bin (and leaves popup search).

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const RECYCLE_BIN_UUID = "cmVjeWNsZS1iaW4=";
const NORMAL_TITLE = "Personal login";

async function popupText(popup: Page): Promise<string> {
    return popup.evaluate(() => document.body.innerText);
}

// Clicks a button of the open confirmation dialog (the popup's own "Remove passkey" button is also on the card).
async function clickDialogButton(popup: Page, label: string): Promise<void> {
    await waitFor(
        () =>
            popup.evaluate((text: string) => {
                const dialog = document.querySelector(".v-overlay--active .v-card");
                const button = Array.from(dialog?.querySelectorAll("button") ?? []).find(
                    b => (b.textContent ?? "").trim().toLowerCase() === text.toLowerCase()
                ) as HTMLButtonElement | undefined;
                if (!button) return false;
                button.click();
                return true;
            }, label),
        { description: `the "${label}" button of the confirmation` }
    );
}

describe.skipIf(!browserAvailable())("popup: passkey details and removal (F5)", () => {
    let session: E2ESession;
    let site: PasskeySite;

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

    it("removes the passkey from an entry that keeps its password, and the next sign-in falls through to the browser", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: vaultWithStoredPasskey() });
        await setPasskeysEnabled(session, true);

        const popup = await session.openPopup();
        await session.search(popup, "personal", st => (st.searchResults ?? []).some(r => r.title === NORMAL_TITLE));
        await expandEntry(popup, NORMAL_TITLE);
        await waitFor(async () => (await popupText(popup)).includes("alice@example.test"), {
            description: "the Passkey panel with the passkey's user name"
        });
        expect(await popupText(popup)).toContain("localhost");

        await clickButton(popup, "Remove passkey");
        await waitFor(async () => (await popupText(popup)).includes("The password is kept."), {
            description: "the confirmation that keeps the password"
        });
        await clickDialogButton(popup, "Remove passkey");
        await waitFor(async () => (await popupText(popup)).includes("The passkey was removed."), {
            description: "the removal confirmation"
        });

        // The mock stored the change: the passkey is gone and the password is still there.
        const [call] = session.mock.callsTo("RemovePasskey");
        expect(call.params).toMatchObject([{ mode: "passkey", dbFileName: "personal.kdbx" }]);
        expect(storedPasskeysIn(session)).toHaveLength(0);
        const entry = session.mock.databases[0].entries.find(e => e.title === NORMAL_TITLE);
        expect(entry?.authenticationMethods).toEqual(["password"]);
        expect(entry?.fields.some(f => f.valuePath === "Password" && f.storedValue === "personal-pass")).toBe(true);

        // A sign-in on the site with the removed passkey's id is not Kee's: no consent window, and only the lookup.
        const rawId = (call.params as any[])[0].credentialId as string;
        const page = await openSiteOn(session, site, RP_ID);
        await VirtualAuthenticator.attach(page);
        const start = session.mock.methodsCalled().length;
        // The browser's own answer ends the call (no credential matches it); abortAfterMs ends it if it waits.
        await siteCall(page, "runGet", { ...getSpec(rawId, RP_ID), abortAfterMs: 5000 });
        expect(consentWindowCount(session)).toBe(0);
        expect(passkeyRpcsSince(session, start)).toEqual(["FindPasskeys"]);
    });

    it("moves a passkey-only entry to the recycle bin, and it then leaves popup search", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVaultWithRecycleBin() });
        await setPasskeysEnabled(session, true);
        await createPasskeyVia(session, await openSiteOn(session, site, RP_ID), RP_ID);

        const popup = await session.openPopup();
        await session.search(popup, "passkey test site", st => (st.searchResults ?? []).some(r => r.title === PASSKEY_ENTRY_TITLE));
        await expandEntry(popup, PASSKEY_ENTRY_TITLE);
        await clickButton(popup, "Remove passkey");
        await waitFor(async () => (await popupText(popup)).includes("This entry holds only this passkey."), {
            description: "the passkey-only choices"
        });
        await clickDialogButton(popup, "Move entry to recycle bin");
        await waitFor(async () => (await popupText(popup)).includes("The entry was moved to the recycle bin."), {
            description: "the recycle bin confirmation"
        });

        const [call] = session.mock.callsTo("RemovePasskey");
        expect(call.params).toMatchObject([{ mode: "entry" }]);
        expect(session.mock.databases[0].entries.find(e => e.title === PASSKEY_ENTRY_TITLE)?.groupUuid).toBe(RECYCLE_BIN_UUID);

        // Once the popup has the new lists, the entry is no longer found.
        await waitFor(
            async () => !JSON.stringify((await session.popupState(popup))?.KeePassDatabases ?? []).includes(PASSKEY_ENTRY_TITLE),
            { description: "the entry to leave the popup's entry lists" }
        );
        await session.search(popup, "passkey test site", () => true);
        expect((await session.popupState(popup))?.searchResults ?? []).toEqual([]);
    });

    it("says so, and leaves the entry alone, when the database has no recycle bin", async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
        await createPasskeyVia(session, await openSiteOn(session, site, RP_ID), RP_ID);

        const popup = await session.openPopup();
        await session.search(popup, "passkey test site", st => (st.searchResults ?? []).some(r => r.title === PASSKEY_ENTRY_TITLE));
        await expandEntry(popup, PASSKEY_ENTRY_TITLE);
        await clickButton(popup, "Remove passkey");
        await waitFor(async () => (await popupText(popup)).includes("This entry holds only this passkey."), {
            description: "the passkey-only choices"
        });
        await clickDialogButton(popup, "Move entry to recycle bin");
        await waitFor(async () => (await popupText(popup)).includes("The recycle bin is turned off in KeePass"), {
            description: "the recycle bin error"
        });

        const entry = session.mock.databases[0].entries.find(e => e.title === PASSKEY_ENTRY_TITLE);
        expect(entry?.groupUuid).toBeUndefined();
        expect(storedPasskeysIn(session)).toHaveLength(1);
        await session.search(popup, "passkey test site", st => (st.searchResults ?? []).some(r => r.title === PASSKEY_ENTRY_TITLE));
    });
});
