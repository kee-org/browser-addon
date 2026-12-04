import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { fieldValue } from "../harness/saveFlow";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { defaultVault, retryVault } from "../mock/fixtures";

// Auto-submit safety. With "When Kee chooses a form" set to Fill and submit, Kee submits a login form
// once. When the site shows the same form again within the same sign-in (it rejected the password),
// Kee fills it again but does not submit it again.
const V1 = [...BASE_FEATURES];
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

describe.skipIf(!browserAvailable())("auto-submit safety", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
        await session.setAutoSubmitForms(true);
    }, 120000);

    afterAll(async () => {
        // Restore the setting, so that a later run of this profile starts from the default.
        await session?.setAutoSubmitForms(false).catch(() => undefined);
        await session?.close();
    });

    beforeEach(() => {
        session.login.resetHits();
    });

    afterEach(async () => {
        await session.endTest();
    });

    describe.each([
        ["DTO v2", V2],
        ["DTO v1", V1]
    ])("%s", (_mode, features) => {
        it("submits a wrong password once, fills the re-shown form again, and does not submit it again", async () => {
            await session.connectVault({ features, databases: retryVault() });
            const login = await session.openLoginPage("/retry/login");

            // The first submit is Kee's, and the site answers with the same form and the error.
            await waitFor(() => login.url().includes("/retry/check"), {
                description: "the first auto-submit to reach /retry/check"
            });
            await waitFor(async () => (await fieldValue(login, "#password")) === "wrong-pass", {
                description: "the password to be filled again on the re-shown form"
            });
            expect(await fieldValue(login, "#username")).toBe("alice");
            expect(await login.$eval("#error", el => el.textContent)).toBe("Wrong password");

            // Kee must not submit the same form again. The window is long enough for a second submit.
            await quietWindow(3000);
            expect(session.login.hits("/retry/check")).toBe(1);
            expect(login.url()).toContain("/retry/check");
        });
    });

    describe("single-step control", () => {
        it("still auto-submits a correct single-step login once", async () => {
            await session.connectVault({ features: V2, databases: defaultVault() });
            const login: Page = await session.openLoginPage("/login");

            await waitFor(() => session.login.hits("/submitted") > 0, {
                description: "the login form to be auto-submitted to /submitted"
            });
            await quietWindow(2000);
            expect(session.login.hits("/submitted")).toBe(1);
            expect(login.url()).toContain("/submitted");
        });
    });
});
