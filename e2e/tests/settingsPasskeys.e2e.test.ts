import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";

// P3.7: the passkeys setting is on the settings page, off by default.
describe.skipIf(!browserAvailable())("settings page: passkeys setting (P3.7)", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    it("shows the 'Use Kee for passkeys' checkbox, unchecked by default", async () => {
        const page = await session.openUrl(`chrome-extension://${session.extensionId}/dist/settings/index.html`);
        try {
            const selector = "#pref_passkeysEnabled_label";
            await page.waitForSelector(selector, { visible: true, timeout: 15000 });
            expect(await page.$eval(selector, el => (el as HTMLInputElement).checked)).toBe(false);
        } finally {
            await page.close().catch(() => undefined);
        }
    });

    it("F4: shows the 'Let sites add passkeys to my logins automatically' checkbox, unchecked by default", async () => {
        const page = await session.openUrl(`chrome-extension://${session.extensionId}/dist/settings/index.html`);
        try {
            const selector = "#pref_passkeysAutoUpgrade_label";
            await page.waitForSelector(selector, { visible: true, timeout: 15000 });
            expect(await page.$eval(selector, el => (el as HTMLInputElement).checked)).toBe(false);
        } finally {
            await page.close().catch(() => undefined);
        }
    });
});
