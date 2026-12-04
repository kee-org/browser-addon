import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { fieldValue } from "../harness/saveFlow";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { threeStepVault } from "../mock/fixtures";

// Stored sign-in steps: an entry whose fields carry different pages (DTO v2 `page`) is a multi-step
// entry. On a page that holds only some of its fields, Kee fills just that step's fields. A session
// without DTO v2 ignores the pages, so the same entry is filled as a whole, as before.
const V1 = [...BASE_FEATURES];
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

describe.skipIf(!browserAvailable())("stored sign-in steps", () => {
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

    // Waits until a page field holds the value Kee is expected to fill.
    async function waitForValue(page: Page, selector: string, value: string): Promise<void> {
        await waitFor(async () => (await fieldValue(page, selector)) === value, {
            description: `${selector} to hold "${value}"`
        });
    }

    // Clicks the step's submit button with a real click and waits for the next page to load.
    async function submitStep(page: Page): Promise<void> {
        await Promise.all([
            page.waitForNavigation({ waitUntil: "domcontentloaded" }),
            page.click("button[type=submit]")
        ]);
    }

    describe("DTO v2", () => {
        it("fills each step's field on its own page: the customer number, then the memorable word, then the password", async () => {
            await session.connectVault({ features: V2, databases: threeStepVault() });
            const customer = await session.openLoginPage("/three-step/customer");
            await waitForValue(customer, "#customer", "12345678");

            await submitStep(customer);
            await waitForValue(customer, "#memorable", "plum");

            await submitStep(customer);
            await waitForValue(customer, "#password", "bank-pass");
        });

        it("fills only the memorable word on a memorable-word page opened directly", async () => {
            await session.connectVault({ features: V2, databases: threeStepVault() });
            const memorable = await session.openLoginPage("/three-step/memorable");
            await waitForValue(memorable, "#memorable", "plum");
        });

        it("marks the matched entry with its step, 'Step 2 of 3', in the popup", async () => {
            await session.connectVault({ features: V2, databases: threeStepVault() });
            const memorable = await session.openLoginPage("/three-step/memorable");
            await waitForValue(memorable, "#memorable", "plum");

            await memorable.bringToFront();
            const popup = await session.openPopupInBackground();
            await waitFor(
                async () => (await popup.evaluate(() => document.body.innerText)).includes("Step 2 of 3"),
                { description: "the 'Step 2 of 3' marker in the popup" }
            );
            const titles = await popup.$$eval("#searchPanel > .v-card span.text-truncate", els =>
                els.map(el => (el.textContent ?? "").trim())
            );
            expect(titles).toContain("Bank");
        });

        it("fills all three fields on a page that asks for all of them at once", async () => {
            await session.connectVault({ features: V2, databases: threeStepVault() });
            const all = await session.openLoginPage("/three-step/all");
            await waitForValue(all, "#customer", "12345678");
            await waitForValue(all, "#memorable", "plum");
            await waitForValue(all, "#password", "bank-pass");
        });
    });

    describe("DTO v1 baseline", () => {
        // A session without DTO v2 ignores the pages. The entry is matched as a whole, and each page's
        // form fills the entry's field with the same id, so the one-field customer page is filled with
        // the customer number (the field-match ratio does not stop it). Recorded as observed, so that a
        // change in v1 behaviour shows up here.
        it("fills the customer number into the one-field customer page, as the whole entry is matched", async () => {
            await session.connectVault({ features: V1, databases: threeStepVault() });
            const customer = await session.openLoginPage("/three-step/customer");
            await waitForValue(customer, "#customer", "12345678");
        });

        it("fills the password into the password page, with no step needed", async () => {
            await session.connectVault({ features: V1, databases: threeStepVault() });
            const password = await session.openLoginPage("/three-step/password");
            await waitForValue(password, "#password", "bank-pass");
        });
    });
});
