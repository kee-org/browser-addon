import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { expandEntry } from "../harness/popupDriver";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { defaultVault } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The database line of the card with this title, or null when the card has none.
async function databaseLine(popup: Page, title: string): Promise<string | null> {
    return popup.$$eval(
        ".v-card",
        (cards, wanted) => {
            const card = cards.find(
                c => (c.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() === wanted
            );
            return card?.querySelector(".kee-entry-database")?.textContent?.trim() ?? null;
        },
        title
    );
}

describe.skipIf(!browserAvailable())("entry database name", () => {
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

    it("shows the database only in the expanded view when several databases are open", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const popup = await session.openPopup();
        await session.search(popup, "login", st => (st.searchResults ?? []).length >= 2);

        expect(await databaseLine(popup, "Work login")).toBeNull();

        await expandEntry(popup, "Work login");
        expect(await databaseLine(popup, "Work login")).toBe("Work");
        // The other card is still collapsed.
        expect(await databaseLine(popup, "Personal login")).toBeNull();
    });

    it("does not show the database when only one is open", async () => {
        await session.connectVault({ features: V2, databases: [defaultVault()[0]] });
        const popup = await session.openPopup();
        await session.search(popup, "login", st => (st.searchResults ?? []).length >= 1);

        await expandEntry(popup, "Personal login");
        expect(await databaseLine(popup, "Personal login")).toBeNull();
    });
});
