import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { startTestSite, TestSiteHandle } from "../harness/testSite";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    BASE_FEATURES,
    FEATURE_CUSTOM_PASSWORD_PROFILE,
    FEATURE_DTO_V2,
    FEATURE_DTO_V2_R2
} from "../mock/keeVaultMock";

// The password generator in the popup (src/common/components/PasswordGenerator.vue), opened two ways.
//
// 1. By choosing "Generate new password" in the page's context menu. A test cannot choose an item of
//    the browser's own menu, so it calls the listener that Kee registered for
//    chrome.contextMenus.onClicked, exactly as the browser does (see e2e/harness/menuHooks.ts, which
//    adds the hook to the STAGED copy of the background only). Everything after that is real: the
//    background, chrome.action.openPopup, the popup that Chromium opens, the page's field, Insert.
//    Not covered here, because a test cannot do it reliably:
//    - the keyboard command (the same background code, but its listener is not driven here);
//    - a click that wakes a background that was suspended. That is where "nothing happens" came
//      from: the woken background is not connected, knows no tabs, and its toolbar action is
//      disabled until it has started, so openPopup() was rejected ("Popup is disabled"), and an
//      earlier version dropped the click before that. Chromium's service worker cannot be restarted
//      reliably from Puppeteer (it keeps a stale target). It was checked by hand in Firefox 160 by
//      forcing the background to suspend (extensions.background.idle.timeout) and then choosing the
//      menu item: the popup now opens and says what is wrong;
//    - Firefox in general.
// 2. By the popup's own menu, which is the only way to open it without a field.

const FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_CUSTOM_PASSWORD_PROFILE];

// The passwordrules of testsite/public/insert-target.html: lower and digit required, "-" and "_"
// allowed, 12 to 16 characters.
function meetsPageRules(password: string): boolean {
    return (
        password.length >= 12 &&
        password.length <= 16 &&
        /^[-_0-9a-z]+$/.test(password) &&
        /[a-z]/.test(password) &&
        /[0-9]/.test(password)
    );
}

describe.skipIf(!browserAvailable())("password generator in the popup", () => {
    let session: E2ESession;
    let site: TestSiteHandle;

    beforeAll(async () => {
        site = await startTestSite();
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
        await site?.close();
    });

    afterEach(async () => {
        await session.closeActionPopups();
        await session.endTest();
    });

    // Opens the test page and reloads it so that the content script has registered with the background.
    async function openTestPage(): Promise<Page> {
        const page = await session.openUrl(`${site.origin}/insert-target.html`);
        await page.reload({ waitUntil: "load" });
        await page.bringToFront();
        await quietWindow(500);
        return page;
    }

    async function rightClick(page: Page, selector: string): Promise<void> {
        const box = await page.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x, box.y, { button: "right" });
    }

    function actionPopupText(): Promise<string> {
        return session.evalInActionPopup<string>("document.body.innerText");
    }

    function actionPopupButtons(): Promise<string[]> {
        return session.evalInActionPopup<string[]>(
            "[...document.querySelectorAll('.v-dialog button')].map(b => (b.textContent || '').trim().toLowerCase())"
        );
    }

    // The password the popup is showing, revealed.
    async function revealedPassword(): Promise<string> {
        await waitFor(
            () => session.evalInActionPopup<boolean>(
                "(document.querySelector('[style*=\"monospace\"] .flex-grow-1')?.textContent ?? '').includes('*')"
            ),
            { description: "the generated password to be shown" }
        );
        await session.evalInActionPopup("document.querySelector('[style*=\"monospace\"] button').click()");
        return waitFor(
            async () => {
                const text = await session.evalInActionPopup<string>(
                    "(document.querySelector('[style*=\"monospace\"] .flex-grow-1')?.textContent ?? '').trim()"
                );
                return text.length > 0 && !text.includes("*") ? text : null;
            },
            { description: "the revealed password" }
        );
    }

    async function clickPopupButton(label: RegExp): Promise<void> {
        const clicked = await session.evalInActionPopup<boolean>(
            `(() => { const b = [...document.querySelectorAll('.v-dialog button')].find(x => ${label}.test(x.textContent || '')); if (!b) return false; b.click(); return true; })()`
        );
        expect(clicked).toBe(true);
    }

    describe("chosen in the page's context menu", () => {
        it("opens the popup at the generator, offers Insert and Also copy (checked), and inserts into the field that was clicked", async () => {
            await session.connectVault({ features: FEATURES });
            const page = await openTestPage();
            const tabId = await session.tabIdOf(page);

            await rightClick(page, "#password");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);

            await waitFor(async () => (await session.openPopupOutcome()).openPopup.includes("resolved"), {
                description: "chrome.action.openPopup to succeed"
            });
            // The popup shows the generator, not the search screen, with the site's rules from the field.
            await waitFor(async () => (await actionPopupText()).includes("Password profile"), {
                description: "the generator in the popup"
            });
            // The site's rules arrive a moment after the generator appears
            const suitable = `Suitable for ${new URL(site.origin).hostname}`;
            await waitFor(async () => (await actionPopupText()).includes(suitable), {
                description: "the site's rules to be offered"
            });
            expect(await actionPopupText()).toContain("Also copy to clipboard");
            const buttons = await actionPopupButtons();
            expect(buttons).toContain("insert and copy");
            expect(buttons).toContain("close");
            // The option starts checked
            expect(
                await session.evalInActionPopup<boolean>("document.querySelector('.v-dialog .v-checkbox input').checked")
            ).toBe(true);

            // The password was made from the field's passwordrules
            const call = await waitFor(() => session.mock.callsTo("GeneratePasswordFromProfileWithoutBackup")[0], {
                description: "a GeneratePasswordFromProfileWithoutBackup call"
            });
            expect((call.params as any[])[0].length).toBe(16);
            const shown = await revealedPassword();
            expect(meetsPageRules(shown)).toBe(true);

            await clickPopupButton(/insert and copy/i);

            // The password is in the field that was right-clicked, and only there
            await waitFor(async () => (await page.$eval("#password", el => (el as HTMLInputElement).value)) === shown, {
                description: "the password to be inserted into the field"
            });
            expect(await page.$eval("#username", el => (el as HTMLInputElement).value)).toBe("");
            expect(await page.$eval("#note", el => (el as HTMLInputElement).value)).toBe("");
            // The password was used, so its backup is stored exactly once (the copy and the insert both report it)
            await waitFor(() => session.mock.callsTo("BackupGeneratedPassword").length >= 1, {
                description: "the backup of the inserted password"
            });
            await quietWindow(500);
            const backups = session.mock.callsTo("BackupGeneratedPassword");
            expect(backups).toHaveLength(1);
            expect((backups[0].params as unknown[])[0]).toBe(shown);
            // The popup closes itself when it is done
            await waitFor(
                () => !session.browserTargetUrls().some(u => u.endsWith("/dist/popup/index.html")),
                { description: "the popup to close" }
            );
        });

        it("says Insert, not Insert and copy, when the option is unticked", async () => {
            await session.connectVault({ features: FEATURES });
            const page = await openTestPage();
            const tabId = await session.tabIdOf(page);

            await rightClick(page, "#note");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);
            await waitFor(async () => (await actionPopupButtons()).includes("insert and copy"), {
                description: "Insert and copy"
            });
            await session.evalInActionPopup("document.querySelector('.v-dialog .v-checkbox input').click()");
            await waitFor(async () => (await actionPopupButtons()).includes("insert"), { description: "Insert" });
            expect(await actionPopupButtons()).not.toContain("insert and copy");

            await clickPopupButton(/^\s*insert\s*$/i);
            await waitFor(async () => (await page.$eval("#note", el => (el as HTMLInputElement).value)) !== "", {
                description: "the password to be inserted into the note field"
            });
        });

        it("offers Copy only, with no Also copy option, for a field that cannot take a value", async () => {
            await session.connectVault({ features: FEATURES });
            const page = await openTestPage();
            const tabId = await session.tabIdOf(page);

            await rightClick(page, "#readonly");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);
            await waitFor(async () => (await actionPopupText()).includes("Password profile"), { description: "the generator" });
            await quietWindow(500);
            const buttons = await actionPopupButtons();
            expect(buttons).toContain("copy");
            expect(buttons.some(b => b.includes("insert"))).toBe(false);
            expect(await actionPopupText()).not.toContain("Also copy");
        });

        it("offers Copy only when the click was not on an editable field", async () => {
            await session.connectVault({ features: FEATURES });
            const page = await openTestPage();
            const tabId = await session.tabIdOf(page);

            await rightClick(page, "h1, body");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: false, frameId: 0 }, tabId);
            await waitFor(async () => (await actionPopupText()).includes("Password profile"), { description: "the generator" });
            expect(await actionPopupButtons()).toContain("copy");
            expect(await actionPopupText()).not.toContain("Also copy");
        });
    });

    describe("chosen in the popup's own menu", () => {
        async function openGeneratorFromPopupMenu(): Promise<Page> {
            const popup = await session.openPopup();
            await popup.click(".v-footer .ms-auto");
            await waitFor(
                () =>
                    popup.evaluate(() => {
                        const item = [...document.querySelectorAll(".v-list-item")].find(i =>
                            /generate new password/i.test(i.textContent ?? "")
                        );
                        if (!item) return false;
                        (item as HTMLElement).click();
                        return true;
                    }),
                { description: "the Generate new password menu item" }
            );
            await waitFor(() => popup.$('[style*="monospace"]'), { description: "the generator dialog" });
            return popup;
        }

        it("generates a password as soon as it opens, and offers Copy only", async () => {
            await session.connectVault({ features: FEATURES });
            const popup = await openGeneratorFromPopupMenu();
            await waitFor(
                () =>
                    popup
                        .$eval('[style*="monospace"] .flex-grow-1', el => (el.textContent ?? "").includes("*"))
                        .catch(() => false),
                { description: "the generated password to be shown" }
            );
            expect(session.mock.callsTo("GeneratePasswordWithoutBackup").length).toBeGreaterThan(0);
            expect(session.mock.callsTo("GeneratePassword")).toHaveLength(0);
            const buttons = await popup.evaluate(() =>
                [...document.querySelectorAll(".v-dialog button")].map(b => (b.textContent ?? "").trim().toLowerCase())
            );
            expect(buttons).toContain("copy");
            expect(buttons.some(b => b.includes("insert"))).toBe(false);
            expect(await popup.$(".v-dialog .v-checkbox")).toBeNull();
            // Opening the generator uses no password, so nothing is backed up
            await quietWindow(500);
            expect(session.mock.callsTo("BackupGeneratedPassword")).toHaveLength(0);
        });

        it("stores the backup of the password once when it is copied", async () => {
            await session.connectVault({ features: FEATURES });
            const popup = await openGeneratorFromPopupMenu();
            await waitFor(
                () =>
                    popup
                        .$eval('[style*="monospace"] .flex-grow-1', el => (el.textContent ?? "").includes("*"))
                        .catch(() => false),
                { description: "the generated password to be shown" }
            );
            // Revealed, so the test knows which password was copied
            await popup.evaluate(() => (document.querySelector('[style*="monospace"] button') as HTMLElement).click());
            const shown = await waitFor(
                async () => {
                    const text = await popup.$eval('[style*="monospace"] .flex-grow-1', el => (el.textContent ?? "").trim());
                    return text.length > 0 && !text.includes("*") ? text : null;
                },
                { description: "the revealed password" }
            );
            expect(session.mock.callsTo("BackupGeneratedPassword")).toHaveLength(0);

            await popup.evaluate(() => {
                const b = [...document.querySelectorAll(".v-dialog button")].find(x => /^\s*copy\s*$/i.test(x.textContent ?? ""));
                (b as HTMLElement | undefined)?.click();
            });
            const backups = await waitFor(
                () => {
                    const calls = session.mock.callsTo("BackupGeneratedPassword");
                    return calls.length >= 1 ? calls : null;
                },
                { description: "the backup of the copied password" }
            );
            await quietWindow(500);
            expect(session.mock.callsTo("BackupGeneratedPassword")).toHaveLength(1);
            expect(backups[0].params as unknown[]).toHaveLength(2);
            expect((backups[0].params as unknown[])[0]).toBe(shown);
        });

        it("does not offer the site entry when the page gave no rules", async () => {
            await session.connectVault({ features: FEATURES });
            const popup = await openGeneratorFromPopupMenu();
            await waitFor(async () => (await popup.evaluate(() => document.body.innerText)).includes("Password profile"), {
                description: "the generator's profile selector"
            });
            await quietWindow(1000);
            expect(await popup.evaluate(() => document.body.innerText)).not.toContain("Suitable for");
            expect(session.mock.callsTo("GeneratePasswordFromProfileWithoutBackup")).toHaveLength(0);
            expect(session.mock.callsTo("GeneratePasswordFromProfile")).toHaveLength(0);
        });
    });
});
