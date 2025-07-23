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
import { defaultVault } from "../mock/fixtures";

// What really reaches the system clipboard. Chromium's service worker and popup cannot write to it
// directly, so Kee goes through an offscreen document (src/common/copyStringToClipboard.ts). Two things
// went wrong: the popup closed itself (the generator opened by the keyboard shortcut or context menu)
// before that asynchronous copy had finished, and nothing told the caller whether it had worked.
//
// The clipboard is read back from a page that has been granted permission to do so. Putting a page in
// front closes the action popup (it loses focus), so a test reads the clipboard only after the popup has
// done its work, and writes its starting value before the popup is opened.

const FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_CUSTOM_PASSWORD_PROFILE];
const SENTINEL = "clipboard-not-written";

describe.skipIf(!browserAvailable())("copying to the clipboard", () => {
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

    async function allowClipboard(page: Page): Promise<void> {
        const browser = (session as unknown as { browser: import("puppeteer-core").Browser }).browser;
        await browser
            .defaultBrowserContext()
            .overridePermissions(new URL(page.url()).origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
    }

    async function setClipboard(page: Page, value: string): Promise<void> {
        await page.bringToFront();
        await page.evaluate(v => navigator.clipboard.writeText(v), value);
    }

    async function readClipboard(page: Page): Promise<string> {
        await page.bringToFront();
        return page.evaluate(() => navigator.clipboard.readText());
    }

    async function openGeneratorTestPage(): Promise<Page> {
        const page = await session.openUrl(`${site.origin}/insert-target.html`);
        await page.reload({ waitUntil: "load" });
        await page.bringToFront();
        await quietWindow(500);
        await allowClipboard(page);
        await setClipboard(page, SENTINEL);
        return page;
    }

    async function rightClick(page: Page, selector: string): Promise<void> {
        const box = await page.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x, box.y, { button: "right" });
    }

    function popupButtons(): Promise<string[]> {
        return session.evalInActionPopup<string[]>(
            "[...document.querySelectorAll('.v-dialog button')].map(b => (b.textContent || '').trim().toLowerCase())"
        );
    }

    async function revealedPassword(): Promise<string> {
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
        await session.evalInActionPopup(
            `(() => { const b = [...document.querySelectorAll('.v-dialog button')].find(x => ${label}.test(x.textContent || '')); b.click(); })()`
        );
    }

    async function openGeneratorFor(page: Page, selector: string): Promise<void> {
        const tabId = await session.tabIdOf(page);
        await rightClick(page, selector);
        await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);
    }

    it("copies the generated password when Insert and copy is used as first offered", async () => {
        await session.connectVault({ features: FEATURES });
        const page = await openGeneratorTestPage();

        await openGeneratorFor(page, "#password");
        await waitFor(async () => (await popupButtons()).includes("insert and copy"), { description: "Insert and copy" });
        await quietWindow(1000);
        const password = await revealedPassword();
        await clickPopupButton(/insert and copy/i);

        await waitFor(async () => (await page.$eval("#password", el => (el as HTMLInputElement).value)) === password, {
            description: "the password to be inserted"
        });
        // The popup closes itself, after the copy.
        await waitFor(() => !session.browserTargetUrls().some(u => u.endsWith("/dist/popup/index.html")), {
            description: "the popup to close"
        });
        expect(await readClipboard(page)).toBe(password);
    });

    it("copies the generated password when the generator can only copy", async () => {
        await session.connectVault({ features: FEATURES });
        const page = await openGeneratorTestPage();

        await openGeneratorFor(page, "#readonly");
        await waitFor(async () => (await popupButtons()).includes("copy"), { description: "Copy" });
        await quietWindow(1000);
        const password = await revealedPassword();
        await clickPopupButton(/^\s*copy\s*$/i);

        await waitFor(() => !session.browserTargetUrls().some(u => u.endsWith("/dist/popup/index.html")), {
            description: "the popup to close"
        });
        expect(await readClipboard(page)).toBe(password);
    });

    it("copies the password of an entry from the popup that a field's Kee icon opened", async () => {
        await session.connectVault({ features: FEATURES, databases: defaultVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await login.$eval("#password", (e: any) => e.value)) === "personal-pass", {
            description: "autofill from the matched entry"
        });
        await allowClipboard(login);
        await setClipboard(login, SENTINEL);

        const box = await login.$eval("#password", (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await login.mouse.click(box.x - 8, box.y);
        await waitFor(async () => (await session.evalInActionPopup<number>("document.querySelectorAll('#searchPanel > .v-card').length")) > 0, {
            description: "the matched entry in the popup"
        });

        // Expand the entry as the popup does for the arrow-right key (keyup on the card). If the details
        // have not arrived, the card is collapsed and expanded again, as popupDriver.expandEntry does.
        let lastPress = 0;
        await waitFor(
            async () => {
                const ready = await session.evalInActionPopup<boolean>(
                    "!!document.querySelector('#searchPanel > .v-card i.mdi-pencil')"
                );
                if (ready) return true;
                if (Date.now() - lastPress > 2000) {
                    lastPress = Date.now();
                    await session.evalInActionPopup(
                        "(() => { const card = document.querySelector('#searchPanel > .v-card'); for (const key of [\"ArrowLeft\", \"ArrowRight\"]) card.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true })); })()"
                    );
                }
                return false;
            },
            { description: "the details of the matched entry in the popup", timeout: 20000 }
        );

        // The password field shows asterisks; its copy button is in the same row.
        const pressed = await session.evalInActionPopup<boolean>(`(() => {
            const mask = Array.from(document.querySelectorAll('#searchPanel > .v-card span')).find(s => /^\\*+$/.test((s.textContent ?? '').trim()));
            const button = mask?.closest('.v-sheet')?.parentElement?.querySelector('button');
            if (!button) return false;
            button.click();
            return true;
        })()`);
        expect(pressed).toBe(true);

        // Bringing the page to the front closes the popup, so give its asynchronous copy (through the
        // offscreen document) time to finish first.
        await quietWindow(1500);
        await waitFor(async () => (await readClipboard(login)) === "personal-pass", {
            description: "the entry's password to be copied"
        });
    });
});
