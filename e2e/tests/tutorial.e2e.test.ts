import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { startTutorialSite, TutorialSiteHandle, tutorialSiteDir, DEFAULT_TUTORIAL_SITE_DIR } from "../harness/tutorialSite";
import { fieldValue } from "../harness/saveFlow";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { MockDatabase, defaultLoginFields } from "../mock/vaultModel";

// Baseline regression tests for the Kee tutorial (tutorial-kee-pm, static output). They record how
// Kee fills the tutorial's login forms today, so that detection changes can be checked against
// them. Only the pages with a login form are tested: step 2 and step 5 have no fields.
// The folder comes from TUTORIAL_SITE_DIR or DEFAULT_TUTORIAL_SITE_DIR; without it the suite skips.
const siteDir = tutorialSiteDir();
// Shown in the test output when the folder is missing, so the skip explains itself.
const suiteName = siteDir
    ? "Kee tutorial site, DTO v2 (baseline)"
    : `Kee tutorial site (skipped: no tutorial site at ${process.env.TUTORIAL_SITE_DIR || DEFAULT_TUTORIAL_SITE_DIR}; set TUTORIAL_SITE_DIR)`;

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// One entry for the tutorial's origin, with the account the tutorial asks the user to create.
function tutorialVault(origin: string): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: "dHV0b3JpYWwtZW50cnktMDAx",
                    title: "Tutorial login",
                    urls: [`${origin}/`],
                    behaviour: "Default",
                    fields: defaultLoginFields("alice", "alice-pass-1"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

describe.skipIf(!browserAvailable() || siteDir === null)(suiteName, () => {
    let session: E2ESession;
    let site: TutorialSiteHandle;

    beforeAll(async () => {
        site = await startTutorialSite(siteDir);
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
        await site?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    // Waits for the entry to fill the username and password of a tutorial page.
    async function expectFilled(page: Page, usernameSelector: string, passwordSelector: string) {
        await waitFor(async () => (await fieldValue(page, passwordSelector)) === "alice-pass-1", {
            description: `the password on ${page.url()} to be autofilled`,
            timeout: 10000
        });
        expect(await fieldValue(page, usernameSelector)).toBe("alice");
    }

    it("index.html (step 1): fills the username and password of the login form", async () => {
        await session.connectVault({ features: V2, databases: tutorialVault(site.origin) });
        const page = await session.openUrl(`${site.origin}/`);

        await expectFilled(page, "#username", "#password");
    });

    it("step3/: fills the username and password of the login form", async () => {
        await session.connectVault({ features: V2, databases: tutorialVault(site.origin) });
        const page = await session.openUrl(`${site.origin}/step3/`);

        await expectFilled(page, "#username", "#password");
    });

    it("step4/: fills the current password, and leaves the two new-password fields empty", async () => {
        await session.connectVault({ features: V2, databases: tutorialVault(site.origin) });
        const page = await session.openUrl(`${site.origin}/step4/`);

        await expectFilled(page, "#username", "#password");
        await quietWindow(1000);
        expect(await fieldValue(page, "#new-password1")).toBe("");
        expect(await fieldValue(page, "#new-password2")).toBe("");
    });
});
