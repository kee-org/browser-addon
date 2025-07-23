import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { clickButton, openEntryEditor } from "../harness/popupDriver";
import { fieldValue, submitAndOpenPopup, typeInto } from "../harness/saveFlow";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { breachVault, defaultVault, richVault } from "../mock/fixtures";

const V1 = [...BASE_FEATURES];
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The warning text as the extension's messages give it (src/common/passwordLeak.ts). The count is
// formatted with toLocaleString, which is "1,234" in the suite's en-US browser.
const WARNING = "This password has appeared in a data breach";
const WARNING_1234 = "This password has appeared in a data breach, seen 1,234 times";
const WARNING_ONCE = "This password has appeared in a data breach, seen once";

// The warning icons of the popup's result cards, by entry title. A card with no icon maps to null.
async function cardWarnings(popup: Page): Promise<Record<string, string | null>> {
    const pairs = await popup.$$eval(".v-card", cards =>
        cards.map(card => ({
            title: (card.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() ?? "",
            label: card.querySelector("span[role='img'][aria-label]")?.getAttribute("aria-label") ?? null
        }))
    );
    const out: Record<string, string | null> = {};
    for (const p of pairs) if (p.title) out[p.title] = p.label;
    return out;
}

// The popup that opens when the Kee icon of a matched field is clicked (see fieldIconPopup.e2e.test.ts).
// Its matched entries are the cards directly under #searchPanel.
async function openPopupFromFieldIcon(session: E2ESession, login: Page): Promise<void> {
    const box = await login.$eval("#password", (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width, y: r.top + r.height / 2 };
    });
    await login.mouse.click(box.x - 8, box.y);
    await waitFor(
        async () =>
            (await session.evalInActionPopup<number>("document.querySelectorAll('#searchPanel > .v-card').length")) > 0,
        { description: "the matched entries in the popup" }
    );
}

describe.skipIf(!browserAvailable())("data-breach warning (passwordLeaked)", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.closeActionPopups();
        await session.endTest();
    });

    it("(a) with DTO v2 shows the warning, with the count, on leaked results and on none else", async () => {
        await session.connectVault({ features: V2, databases: breachVault() });
        const popup = await session.openPopup();
        const state = await session.search(popup, "login", st => (st.searchResults ?? []).length >= 5);

        const byTitle = (title: string) => state.searchResults.find(r => r.title === title);
        expect(byTitle("Breached login").passwordLeaked).toBe(true);
        expect(byTitle("Breached login").passwordLeakCount).toBe(1234);
        expect(byTitle("Secure login").passwordLeaked).toBe(false);
        expect(byTitle("Unknown login").passwordLeaked).toBeUndefined();

        const labels = await waitFor(
            async () => {
                const l = await cardWarnings(popup);
                return Object.keys(l).length >= 5 ? l : null;
            },
            { description: "all five result cards" }
        );
        expect(labels["Breached login"]).toBe(WARNING_1234);
        expect(labels["Breached once login"]).toBe(WARNING_ONCE);
        expect(labels["Breached without count login"]).toBe(WARNING);
        expect(labels["Secure login"]).toBeNull();
        expect(labels["Unknown login"]).toBeNull();
    });

    // Kee Vault 1 (DTO v1) still connects during the Kee Vault 2 rollout (FeatureFlags.requiredEventSession).
    it("(b) with a v1 session shows no warning, even for an entry the vault holds as leaked", async () => {
        await session.connectVault({ features: V1, databases: breachVault() });
        const popup = await session.openPopup();
        const state = await session.search(popup, "login", st => (st.searchResults ?? []).length >= 5);

        // The v1 API never carries the breach members, so nothing reaches the store.
        for (const r of state.searchResults) {
            expect(r.passwordLeaked, `${r.title} has no breach status on v1`).toBeUndefined();
        }
        const labels = await waitFor(
            async () => {
                const l = await cardWarnings(popup);
                return Object.keys(l).length >= 5 ? l : null;
            },
            { description: "all five result cards on v1" }
        );
        for (const [title, label] of Object.entries(labels)) {
            expect(label, `no warning icon on ${title}`).toBeNull();
        }
    });

    it("(c) an update of a leaked entry sends no breach members", async () => {
        const vault = richVault();
        vault[0].entries[0].passwordLeaked = true;
        vault[0].entries[0].passwordLeakCount = 42;
        await session.connectVault({ features: V2, databases: vault });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        const state = await session.search(popup, "personal", st =>
            (st.searchResults ?? []).some((r: any) => r.title === "Personal login")
        );
        // The entry the editor works on is the leaked one, so the test checks a real case.
        expect(state.searchResults.find((r: any) => r.title === "Personal login").passwordLeaked).toBe(true);
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const sent = JSON.stringify(call.params);
        expect(sent).not.toContain("passwordLeaked");
        expect(sent).not.toContain("passwordLeakCount");
        expect(JSON.stringify(call.params[0])).not.toContain("passwordLeak");
    });

    it("(d) the popup opened from a field icon shows the warning icon for a leaked entry", async () => {
        const vault = defaultVault();
        vault[0].entries[0].passwordLeaked = true;
        vault[0].entries[0].passwordLeakCount = 1234;
        await session.connectVault({ features: V2, databases: vault });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the matched entry"
        });

        await openPopupFromFieldIcon(session, login);
        const label = await waitFor(
            () =>
                session.evalInActionPopup<string | null>(
                    "document.querySelector('#searchPanel > .v-card span[role=\"img\"][aria-label]')?.getAttribute('aria-label') ?? null"
                ),
            { description: "the warning icon of the matched entry" }
        );
        expect(label).toBe(WARNING_1234);
        // The popup never holds the password in its markup.
        expect(
            await session.evalInActionPopup<boolean>("document.documentElement.outerHTML.includes('personal-pass')")
        ).toBe(false);
    });
});
