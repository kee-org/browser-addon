import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    BASE_FEATURES,
    FEATURE_CUSTOM_PASSWORD_PROFILE,
    FEATURE_DTO_V2,
    FEATURE_DTO_V2_R2
} from "../mock/keeVaultMock";
import { TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE, defaultVault, twoMatchVault } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_CUSTOM_PASSWORD_PROFILE];

// Guards around the floating popup (src/background/floatingPopup.ts) and the popup in general, written
// before the code that fixes them:
//
// 1. Firefox-like window events. Firefox fires a new window's focus event and its tab's activation
//    BEFORE chrome.windows.create() resolves, and reports a loading tab's url as "about:blank" with no
//    pendingUrl, so Kee cannot tell that the new window's tab is its own popup page and made it the
//    foreground tab (the popup then showed "Entries for this site" instead of the matched entries).
//    Chromium does not behave like that, so session.setFirefoxLikeWindows(true) makes the staged
//    background behave like Firefox (see e2e/harness/menuHooks.ts).
// 2. A fill must go to the page whose Kee icon (or menu) opened the popup, never to whatever page the
//    frame holds by the time the user chooses an entry.
// 3. An entry that is not a fill (a search result) must not navigate a sign-in window.
const POPUP_CARDS = "#searchPanel > .v-card";
const SITE_ENTRIES_HEADER = "#siteEntries";

describe.skipIf(!browserAvailable())("the popup's guards", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.setFirefoxLikeWindows(false).catch(() => undefined);
        await session.closeActionPopups();
        await session.endTest();
    });

    async function clickFieldIcon(login: Page, selector: string): Promise<void> {
        const box = await login.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await login.mouse.click(box.x - 8, box.y);
    }

    async function rightClick(page: Page, selector: string): Promise<void> {
        const box = await page.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x, box.y, { button: "right" });
    }

    async function waitForFloatingPopup() {
        const windows = await waitFor(
            async () => {
                const w = await session.floatingPopupWindows();
                return w.length > 0 ? w : null;
            },
            { description: "the floating popup window" }
        );
        expect(windows).toHaveLength(1);
        return windows[0];
    }

    // The floating popup (or the toolbar popup) as a Puppeteer page, for typing into it
    async function popupPage(): Promise<Page> {
        const target = await waitFor(
            () => session.targets().find(t => t.type() === "page" && t.url().endsWith("/dist/popup/index.html")),
            { description: "the popup's page target" }
        );
        return (await target.page()) as Page;
    }

    function cardTitles(): Promise<string[]> {
        return session.evalInActionPopup<string[]>(
            `Array.from(document.querySelectorAll('${POPUP_CARDS}')).map(card =>
                (card.querySelector('span.text-truncate')?.textContent ?? '').trim())`
        );
    }

    async function waitForCards(count: number): Promise<string[]> {
        return waitFor(
            async () => {
                const titles = await cardTitles();
                return titles.length === count ? titles : null;
            },
            { description: `${count} matched entries in the popup` }
        );
    }

    // Clicks the entry the way a user does: on its title row
    async function chooseEntry(title: string): Promise<void> {
        const clicked = await session.evalInActionPopup<boolean>(
            `(() => {
                const span = Array.from(document.querySelectorAll('${POPUP_CARDS} span.text-truncate'))
                    .find(s => (s.textContent ?? '').trim() === ${JSON.stringify(title)});
                if (!span) return false;
                span.click();
                return true;
            })()`
        );
        expect(clicked).toBe(true);
    }

    async function fieldValues(page: Page) {
        return {
            username: await page.$eval("#username", el => (el as HTMLInputElement).value),
            password: await page.$eval("#password", el => (el as HTMLInputElement).value)
        };
    }

    // Kee puts its icon into a field (as the field's background image) once it has the matches for it
    function waitForFieldIcon(page: Page): Promise<unknown> {
        return waitFor(
            () => page.$eval("#password", el => (el as HTMLElement).style.backgroundImage.includes("url(")),
            { description: "Kee's icon to appear in the field (the page's matches have arrived)" }
        );
    }

    // Opens the sign-in window from an opener page and waits for Kee to know its matches
    async function openSigninWindow(): Promise<{ opener: Page; signin: Page; tabId: number }> {
        const opener = await session.openLoginPage("/opener");
        const signin = await session.openSigninWindow(opener);
        const tabId = await session.tabIdOf(signin);
        expect(await session.windowTypeOfTab(tabId)).toBe("popup");
        await signin.bringToFront();
        // Both entries match, so the form is not autofilled; wait until the menu shows the matches,
        // which is when the background has them
        await waitFor(async () => (await session.contextMenuItems()).some(i => i.id === "matchedLogin-0-1"), {
            description: "the sign-in window's matches to reach the background"
        });
        await waitForFieldIcon(signin);
        return { opener, signin, tabId };
    }

    async function openNormalLoginPage(): Promise<Page> {
        const login = await session.openLoginPage("/login");
        await login.bringToFront();
        await waitFor(async () => (await session.contextMenuItems()).some(i => i.id === "matchedLogin-0-1"), {
            description: "the page's matches to reach the background"
        });
        await waitForFieldIcon(login);
        return login;
    }

    function expectedFill(title: string) {
        return title === TWO_MATCH_SECOND_TITLE
            ? { username: "carol", password: "second-pass" }
            : { username: "alice", password: "personal-pass" };
    }

    // Choosing the second matched entry fills the page and closes the floating popup
    async function chooseSecondAndExpectFill(page: Page, titles: string[]): Promise<void> {
        await chooseEntry(titles[1]);
        const expected = expectedFill(titles[1]);
        await waitFor(async () => (await fieldValues(page)).password === expected.password, {
            description: "the form to be filled with the chosen entry"
        });
        expect(await fieldValues(page)).toEqual(expected);
        await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
            description: "the floating popup to close"
        });
    }

    describe("with Firefox-like window events", () => {
        it("in a sign-in window, the field icon opens the floating popup with the matched entries (not the site entries), and choosing one fills the sign-in window", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin } = await openSigninWindow();
            await session.setFirefoxLikeWindows(true);

            await clickFieldIcon(signin, "#password");
            await waitForFloatingPopup();

            // Both matches, in the order they were found, the first one focused
            const titles = await waitForCards(2);
            expect([...titles].sort()).toEqual([TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE].sort());
            await waitFor(
                () =>
                    session.evalInActionPopup<boolean>(
                        `document.activeElement === document.querySelector('${POPUP_CARDS}')`
                    ),
                { description: "the first matched entry to have keyboard focus" }
            );
            // The popup has the sign-in page's matches, so it does not fall back to the entries for the site
            await quietWindow(600);
            expect(await session.evalInActionPopup<boolean>(`!document.querySelector('${SITE_ENTRIES_HEADER}')`)).toBe(
                true
            );
            expect((await session.contextMenuItems()).map(i => i.id)).toContain("matchedLogin-0-1");

            await chooseSecondAndExpectFill(signin, titles);
        });

        it("in a sign-in window, the password generator from the context menu opens in the floating popup and inserts into that window's field", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin, tabId } = await openSigninWindow();
            await session.setFirefoxLikeWindows(true);

            await rightClick(signin, "#password");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);
            await waitForFloatingPopup();

            const text = () => session.evalInActionPopup<string>("document.body.innerText");
            await waitFor(async () => (await text()).includes("Password profile"), { description: "the generator" });
            await waitFor(
                () =>
                    session.evalInActionPopup<boolean>(
                        "(document.querySelector('[style*=\"monospace\"] .flex-grow-1')?.textContent ?? '').includes('*')"
                    ),
                { description: "the generated password to be shown" }
            );
            await session.evalInActionPopup("document.querySelector('[style*=\"monospace\"] button').click()");
            const shown = await waitFor(
                async () => {
                    const t = await session.evalInActionPopup<string>(
                        "(document.querySelector('[style*=\"monospace\"] .flex-grow-1')?.textContent ?? '').trim()"
                    );
                    return t.length > 0 && !t.includes("*") ? t : null;
                },
                { description: "the revealed password" }
            );
            const clicked = await session.evalInActionPopup<boolean>(
                "(() => { const b = [...document.querySelectorAll('.v-dialog button')].find(x => /insert and copy/i.test(x.textContent || '')); if (!b) return false; b.click(); return true; })()"
            );
            expect(clicked).toBe(true);

            await waitFor(async () => (await fieldValues(signin)).password === shown, {
                description: "the password to be inserted into the sign-in window's field"
            });
            await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
                description: "the floating popup to close"
            });
        });

        it("in a normal window with alwaysOpenFloatingPopup, the field icon opens the floating popup with the matched entries (not the site entries), and choosing one fills the page", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            await session.setAlwaysOpenFloatingPopup(true);
            try {
                const login = await openNormalLoginPage();
                await session.setFirefoxLikeWindows(true);

                await clickFieldIcon(login, "#password");
                await waitForFloatingPopup();
                const titles = await waitForCards(2);
                await quietWindow(600);
                expect(
                    await session.evalInActionPopup<boolean>(`!document.querySelector('${SITE_ENTRIES_HEADER}')`)
                ).toBe(true);
                await chooseSecondAndExpectFill(login, titles);
            } finally {
                await session.setAlwaysOpenFloatingPopup(false);
            }
        });
    });

    describe("a fill goes only to the page whose Kee icon opened the popup", () => {
        it("floating popup: does not fill a sign-in page that replaced it after the click", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin } = await openSigninWindow();

            await clickFieldIcon(signin, "#password");
            await waitForFloatingPopup();
            const titles = await waitForCards(2);

            // The frame now holds a new page (same URL, new document, new Kee port)
            await signin.reload({ waitUntil: "domcontentloaded" });
            await waitForFieldIcon(signin);
            expect(await fieldValues(signin)).toEqual({ username: "", password: "" });

            await chooseEntry(titles[1]);
            // Nothing may arrive in the new page
            await quietWindow(1500);
            expect(await fieldValues(signin)).toEqual({ username: "", password: "" });
        });

        it("toolbar popup: does not fill a page that was reloaded after the click", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const login = await openNormalLoginPage();

            await clickFieldIcon(login, "#password");
            const titles = await waitForCards(2);

            await login.reload({ waitUntil: "domcontentloaded" });
            await waitForFieldIcon(login);
            expect(await fieldValues(login)).toEqual({ username: "", password: "" });

            await chooseEntry(titles[1]);
            await quietWindow(1500);
            expect(await fieldValues(login)).toEqual({ username: "", password: "" });
        });
    });

    describe("a sign-in window is left alone", () => {
        it("a search result chosen in the floating popup opens in a new tab of a normal window, not in the sign-in window", async () => {
            // The News site entry does not match the login page, so it is only found by searching
            const databases = twoMatchVault();
            databases[0].entries.push(defaultVault()[0].entries[1]);
            await session.connectVault({ features: V2, databases });
            const { signin, tabId } = await openSigninWindow();
            const signinUrl = signin.url();

            await clickFieldIcon(signin, "#password");
            await waitForFloatingPopup();
            await waitForCards(2);

            const popup = await popupPage();
            await session.search(popup, "news");
            await waitFor(async () => (await cardTitles()).includes("News site"), {
                description: "the News site search result"
            });
            await chooseEntry("News site");

            // The URL opens in a tab of a normal browser window
            const newsTab = await waitFor(
                () =>
                    session.serviceWorkerEval<{ id: number; windowType: string } | null>(
                        `chrome.tabs.query({}).then(async tabs => {
                            const tab = tabs.find(t => (t.url || t.pendingUrl || "").startsWith("https://news.example.org"));
                            if (!tab) return null;
                            return { id: tab.id, windowType: (await chrome.windows.get(tab.windowId)).type };
                        })`
                    ),
                { description: "a tab for the chosen entry's URL" }
            );
            expect(newsTab.windowType).toBe("normal");
            expect(newsTab.id).not.toBe(tabId);

            // The sign-in window stays on its page
            await quietWindow(500);
            expect(signin.url()).toBe(signinUrl);
            expect(await session.tabIdOf(signin)).toBe(tabId);
        });
    });
});
