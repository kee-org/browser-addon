import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { richVaultWithPasskey, vaultWithPasskeyOnly } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

async function fieldValue(page: Page, selector: string): Promise<string> {
    return page.$eval(selector, el => (el as HTMLInputElement).value);
}

// True when the popup card with this title shows the Passkey chip.
async function passkeyChipOn(popup: Page, title: string): Promise<boolean> {
    return popup.$$eval(
        ".v-card",
        (cards, wanted) =>
            cards.some(card => {
                const cardTitle = (card.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() ?? "";
                return cardTitle === wanted && !!card.querySelector(".kee-passkey-chip");
            }),
        title
    );
}

describe.skipIf(!browserAvailable())("passkey-only entries (C5)", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    it("does not fill a passkey-only entry, still fills the password entry, and lists the passkey entry in search with a chip", async () => {
        await session.connectVault({ features: V2, databases: vaultWithPasskeyOnly() });

        // The password entry for the same site is filled. Two matches would stop autofill, so this also
        // shows the passkey-only entry was left out of the page's matches.
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill of the password entry next to the passkey-only entry"
        });

        // Popup search still finds the passkey-only entry, and marks it with the Passkey chip.
        const popup = await session.openPopup();
        await session.search(popup, "login", st => (st.searchResults ?? []).some(r => r.title === "Passkey login"));
        await waitFor(() => passkeyChipOn(popup, "Passkey login"), {
            description: "the Passkey chip on the passkey-only search result"
        });
        expect(await passkeyChipOn(popup, "Personal login")).toBe(false);
    });

    // P3.8: an entry that has a password and also a passkey still gets the chip, and is still filled.
    it("shows the Passkey chip on an entry that has both a password and a passkey, and still fills it", async () => {
        await session.connectVault({ features: V2, databases: richVaultWithPasskey() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill of the entry that has a password and a passkey"
        });

        const popup = await session.openPopup();
        await session.search(popup, "personal", st => (st.searchResults ?? []).some(r => r.title === "Personal login"));
        await waitFor(() => passkeyChipOn(popup, "Personal login"), {
            description: "the Passkey chip on the password and passkey entry"
        });
    });
});
