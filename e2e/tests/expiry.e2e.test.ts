import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import {
    chooseSelectOption,
    clickButton,
    expandEntry,
    hasButton,
    hasFieldLabel,
    openEntryEditor,
    selectFieldText
} from "../harness/popupDriver";
import { fieldValue, submitAndOpenPopup, submitAndSaveNew, typeInto } from "../harness/saveFlow";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    BASE_FEATURES,
    FEATURE_DTO_V2,
    FEATURE_DTO_V2_R2,
    FEATURE_ENTRY_EXPIRY_WRITE
} from "../mock/keeVaultMock";
import { expiryVault, isoDaysFromToday, vaultWithoutLoginEntry } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];
const V2_WRITE = [...V2, FEATURE_ENTRY_EXPIRY_WRITE];

const NOTICE_TITLE = "Some saved logins need attention";

// The chip on each result card that has one, by entry title.
async function chipsByTitle(popup: Page): Promise<Record<string, string>> {
    const pairs = await popup.$$eval(".v-card", cards =>
        cards.map(card => ({
            title: (card.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() ?? "",
            chip: card.querySelector(".kee-expiry-chip")?.textContent?.trim() ?? null
        }))
    );
    const out: Record<string, string> = {};
    for (const p of pairs) if (p.title && p.chip) out[p.title] = p.chip;
    return out;
}

// The titles of the cards in the popup (search results and matched logins).
async function cardTitles(popup: Page): Promise<string[]> {
    return popup.$$eval(".v-card", cards =>
        cards.map(card => (card.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() ?? "")
    );
}

async function hasText(page: Page, text: string): Promise<boolean> {
    return page.evaluate((wanted: string) => document.body.innerText.includes(wanted), text);
}

// Fills the login page the way a user does and submits it, leaving the popup with the submitted data.
async function submitNewLogin(page: Page): Promise<void> {
    await typeInto(page, "#username", "carol");
    await typeInto(page, "#password", "carol-pass");
}

describe.skipIf(!browserAvailable())("entry expiry", () => {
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

    it("shows a chip for an expired and a soon-to-expire entry, and the exact date when expanded", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2, databases: expiryVault() });
        const popup = await session.openPopup();
        await session.search(popup, "login", st => (st.searchResults ?? []).length >= 2);

        const chips = await waitFor(
            async () => {
                const found = await chipsByTitle(popup);
                return found["Personal login"] && found["Work login"] ? found : null;
            },
            { description: "the expiry chips on both login cards" }
        );
        expect(chips["Personal login"]).toBe("Expired");
        expect(chips["Work login"]).toBe("Expires in 2 days");

        await expandEntry(popup, "Personal login");
        await waitFor(() => hasText(popup, "Expired:"), { description: "the exact expiry line when expanded" });
    });

    it("shows a notice for an expired matched entry, hides it on OK, and keeps it hidden on the same day", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2, databases: expiryVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the matched expired entry (remind mode fills it)"
        });

        await login.bringToFront();
        const popup = await session.openPopupInBackground();
        await popup.bringToFront();
        await waitFor(() => hasText(popup, NOTICE_TITLE), { description: "the expiry notice" });
        expect(await hasText(popup, "Expired")).toBe(true);

        await clickButton(popup, "OK");
        await waitFor(async () => !(await hasText(popup, NOTICE_TITLE)), {
            description: "the notice to go after Later"
        });
        await popup.close();

        // The same day, a new popup: the matched entry is listed, and the notice stays away.
        await login.bringToFront();
        const again = await session.openPopupInBackground();
        await again.bringToFront();
        await waitFor(async () => (await cardTitles(again)).includes("Personal login"), {
            description: "the matched entry card"
        });
        await quietWindow(300);
        expect(await hasText(again, NOTICE_TITLE)).toBe(false);
    });

    it("hide mode: an expired entry is left out of search and of auto-fill, while remind mode fills it", async () => {
        await session.setExpiredEntriesMode("hide");
        try {
            await session.connectVault({ features: V2, databases: expiryVault() });
            const popup = await session.openPopup();
            const state = await session.search(popup, "login", st =>
                (st.searchResults ?? []).some(r => r.title === "Work login")
            );
            expect(state.searchResults.map(r => r.title)).not.toContain("Personal login");

            const login = await session.openLoginPage("/login");
            await waitFor(() => session.mock.callsTo("FindEntries").length > 0, {
                description: "the page to ask for its matches"
            });
            await quietWindow(800);
            expect(await fieldValue(login, "#password")).toBe("");
        } finally {
            await session.setExpiredEntriesMode("remind");
        }

        // Back in remind mode the same entry is filled again.
        await session.connectVault({ features: V2, databases: expiryVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill of the expired entry in remind mode"
        });
    });

    it("the Expires select is not shown for a session that cannot write expiry", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2, databases: vaultWithoutLoginEntry() });
        const login = await session.openLoginPage("/login");
        await submitNewLogin(login);
        const popup = await submitAndOpenPopup(session, login);
        await popup.click("button.pulse-button");
        await waitFor(async () => (await hasButton(popup, "Next")) || (await hasButton(popup, "Save")), {
            description: "the save view"
        });
        expect(await hasFieldLabel(popup, "Expires")).toBe(false);
        // Leave the save view, so the background does not show it to the next test in this file.
        await clickButton(popup, "Cancel");
    });

    it("a new entry saved with Never sends expiryTime \"\" and stores no expiry", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2_WRITE, databases: vaultWithoutLoginEntry() });
        const login = await session.openLoginPage("/login");
        await submitNewLogin(login);
        await submitAndSaveNew(session, login, "Personal");

        const call = await waitFor(() => session.mock.callsTo("AddEntry")[0], { description: "AddEntry" });
        const [dto] = call.params as any[];
        expect(dto.expiryTime).toBe("");

        const stored = session.mock.databases[0].entries.find(e => e.title === "Login test site");
        expect(stored, "the new entry is stored").toBeDefined();
        expect(stored.expiryTime).toBeUndefined();
    });

    it("the Expires select is shown on the save view when the session can write expiry, defaulting to Never for a new entry", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2_WRITE, databases: vaultWithoutLoginEntry() });
        const login = await session.openLoginPage("/login");
        await submitNewLogin(login);
        const popup = await submitAndOpenPopup(session, login);
        await popup.click("button.pulse-button");
        await waitFor(async () => (await hasFieldLabel(popup, "Expires")) && (await hasButton(popup, "Next")), {
            description: "the Expires select on the save view"
        });
        expect(await selectFieldText(popup, "Expires")).toBe("Never");
        await clickButton(popup, "Cancel");
    });

    it("updating an existing entry with Keep omits expiryTime and leaves the stored expiry as it was", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2_WRITE, databases: expiryVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await waitFor(() => hasFieldLabel(popup, "Expires"), { description: "the Expires select when editing" });
        expect(await selectFieldText(popup, "Expires")).toBe("Keep current expiry");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const [dto] = call.params as any[];
        expect(dto).not.toHaveProperty("expiryTime");
        const stored = session.mock.databases[0].entries.find(e => e.title === "Personal login");
        expect(stored.expiryTime).toBe(isoDaysFromToday(-3));
    });

    it("updating an existing entry with a preset sends that ISO time, and the mock stores it", async () => {
        await session.setExpiredEntriesMode("remind");
        await session.connectVault({ features: V2_WRITE, databases: expiryVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await waitFor(() => hasFieldLabel(popup, "Expires"), { description: "the Expires select when editing" });
        await chooseSelectOption(popup, "Expires", "1 month");
        await waitFor(() => hasText(popup, "Expires on"), { description: "the date hint under the preset" });
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const [dto] = call.params as any[];
        expect(dto.expiryTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        const sentMs = Date.parse(dto.expiryTime);
        const now = Date.now();
        expect(sentMs).toBeGreaterThan(now + 27 * 24 * 3600 * 1000);
        expect(sentMs).toBeLessThan(now + 32 * 24 * 3600 * 1000);

        const stored = session.mock.databases[0].entries.find(e => e.title === "Personal login");
        expect(stored.expiryTime).toBe(dto.expiryTime);
    });
});
