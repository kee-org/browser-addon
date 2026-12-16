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
import { TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE, twoMatchVault } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_CUSTOM_PASSWORD_PROFILE];

// The floating popup (src/background/floatingPopup.ts, KF.openPopup): Kee's popup page in an
// extension window of its own, used instead of chrome.action.openPopup() when the page is in a
// window with no toolbar (a sign-in window that the site opened with window.open() and popup
// features) or when the user asked for it (alwaysOpenFloatingPopup). The popup acts on the page that
// was being used (the target tab), and closes itself after an entry is chosen, when the target tab
// closes, and when focus moves to another browser window.
//
// The floating window is a real window of type "popup" whose tab shows /dist/popup/index.html, so
// it is found through chrome.windows (session.floatingPopupWindows) and driven with
// session.evalInActionPopup, as the toolbar popup is.
//
// Not covered, because a headless browser has no window manager to move focus between windows:
// closing the popup when focus moves to another window (onFocusChanged), and refocusing the target
// window when the popup closes. FloatingPopupManager's own logic for both is in the unit tests
// (src/tests/floatingPopup.test.ts). Where the window manager actually puts the window is not
// asserted either; the test checks the position Kee asked for.
const POPUP_CARDS = "#searchPanel > .v-card";
// The matched entries get a wider window than the generator (FLOATING_POPUP_MATCHES_WIDTH)
const POPUP_WIDTH = 460;
const POPUP_HEIGHT = 650;

describe.skipIf(!browserAvailable())("the floating popup", () => {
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

    // Clicks the Kee icon at the right-hand edge of the field, with a real (trusted) mouse click, and
    // returns where the click was on the screen and the screen's available area, as the page sees it.
    async function clickFieldIcon(login: Page, selector: string) {
        await login.evaluate(() => {
            document.addEventListener(
                "click",
                e => {
                    (window as any).__keeTestClick = { screenX: e.screenX, screenY: e.screenY };
                },
                true
            );
        });
        const box = await login.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await login.mouse.click(box.x - 8, box.y);
        return login.evaluate(() => ({
            click: (window as any).__keeTestClick as { screenX: number; screenY: number },
            area: {
                left: (window.screen as any).availLeft ?? 0,
                top: (window.screen as any).availTop ?? 0,
                width: window.screen.availWidth,
                height: window.screen.availHeight
            }
        }));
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
        return { opener, signin, tabId };
    }

    function clamp(value: number, min: number, max: number): number {
        return max < min ? min : Math.min(Math.max(value, min), max);
    }

    describe("in a sign-in window with no toolbar", () => {
        it("opens next to the clicked icon, not through the toolbar popup, lists the matches, fills the chosen non-first entry and closes", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin } = await openSigninWindow();
            const before = await session.openPopupOutcome();
            await session.clearWindowsCreateCalls();

            const { click, area } = await clickFieldIcon(signin, "#password");
            const popupWindow = await waitForFloatingPopup();

            // The toolbar popup was not used, and no notification was raised instead
            const after = await session.openPopupOutcome();
            expect(after.openPopup).toEqual(before.openPopup);
            expect(after.notifications).toEqual(before.notifications);

            // The window is a popup-type window of the expected size, placed near the click: the
            // popup's right edge is at the click (the icon is at the field's right edge), and it
            // is below the click or, with no room below, above it, kept on the screen. Where the
            // window manager actually put it is not asserted.
            const creates = await session.windowsCreateCalls();
            expect(creates).toHaveLength(1);
            const call = creates[0];
            expect(call).toMatchObject({ type: "popup", width: POPUP_WIDTH, height: POPUP_HEIGHT });
            // A one-time token binds the floating popup to this launch (see floatingPopup.ts)
            expect(call.url).toMatch(/\/dist\/popup\/index\.html\?floating=[0-9a-f-]{36}$/);
            expect(popupWindow.type).toBe("popup");
            const expectedLeft = clamp(click.screenX - POPUP_WIDTH, area.left, area.left + area.width - POPUP_WIDTH);
            const clampTop = (t: number) => clamp(t, area.top, area.top + area.height - POPUP_HEIGHT);
            expect(Math.abs(call.left - expectedLeft)).toBeLessThanOrEqual(2);
            expect([clampTop(click.screenY + 16), clampTop(click.screenY - 16 - POPUP_HEIGHT)]).toContain(call.top);

            // The popup lists the sign-in page's matched entries, in the order they were found,
            // with the first one focused
            const titles = await waitForCards(2);
            expect([...titles].sort()).toEqual([TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE].sort());
            await waitFor(
                () =>
                    session.evalInActionPopup<boolean>(
                        `document.activeElement === document.querySelector('${POPUP_CARDS}')`
                    ),
                { description: "the first matched entry to have keyboard focus" }
            );

            // Kee still treats the sign-in window's page as the one in use: the floating popup is
            // never the foreground tab, so the context menu keeps that page's entries
            await quietWindow(600);
            expect((await session.contextMenuItems()).map(i => i.id)).toContain("matchedLogin-0-1");

            // Choosing the second entry fills the sign-in window, not the popup
            const second = titles[1];
            await chooseEntry(second);
            const expected =
                second === TWO_MATCH_SECOND_TITLE
                    ? { username: "carol", password: "second-pass" }
                    : { username: "alice", password: "personal-pass" };
            await waitFor(async () => (await fieldValues(signin)).password === expected.password, {
                description: "the sign-in window's form to be filled with the chosen entry"
            });
            expect(await fieldValues(signin)).toEqual(expected);

            // The floating window closes itself after the choice
            await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
                description: "the floating popup to close"
            });
        });

        it("closes when the sign-in window (its target) is closed", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin } = await openSigninWindow();

            await clickFieldIcon(signin, "#password");
            await waitForFloatingPopup();
            await waitForCards(2);

            await signin.close();

            await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
                description: "the floating popup to close with its target"
            });
        });

        it("opens for the password generator chosen in the context menu, and Insert puts the password into that field", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const { signin, tabId } = await openSigninWindow();
            const before = await session.openPopupOutcome();

            await rightClick(signin, "#password");
            await session.clickContextMenuItem({ menuItemId: "generate-password", editable: true, frameId: 0 }, tabId);

            await waitForFloatingPopup();
            const after = await session.openPopupOutcome();
            expect(after.openPopup).toEqual(before.openPopup);
            expect(after.notifications).toEqual(before.notifications);

            // The generator, not the search screen
            const text = () => session.evalInActionPopup<string>("document.body.innerText");
            await waitFor(async () => (await text()).includes("Password profile"), { description: "the generator" });
            await waitFor(
                () =>
                    session.evalInActionPopup<boolean>(
                        "(document.querySelector('[style*=\"monospace\"] .flex-grow-1')?.textContent ?? '').includes('*')"
                    ),
                { description: "the generated password to be shown" }
            );
            // Reveal it, so the test knows what should be inserted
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
            expect((await fieldValues(signin)).username).toBe("");
            await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
                description: "the floating popup to close"
            });
        });
    });

    describe("in a normal window", () => {
        it("opens the floating popup instead of the toolbar popup when the user always wants it, and acts on the page", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            await session.setAlwaysOpenFloatingPopup(true);
            try {
                const login = await session.openLoginPage("/login");
                await login.bringToFront();
                await waitFor(async () => (await session.contextMenuItems()).some(i => i.id === "matchedLogin-0-1"), {
                    description: "the page's matches to reach the background"
                });
                const before = await session.openPopupOutcome();

                await clickFieldIcon(login, "#password");
                const popupWindow = await waitForFloatingPopup();
                expect(popupWindow.type).toBe("popup");
                expect((await session.openPopupOutcome()).openPopup).toEqual(before.openPopup);

                const titles = await waitForCards(2);
                await chooseEntry(titles[1]);
                await waitFor(async () => (await fieldValues(login)).password !== "", {
                    description: "the login page to be filled"
                });
                const filled = (await fieldValues(login)).username;
                expect(filled).toBe(titles[1] === TWO_MATCH_SECOND_TITLE ? "carol" : "alice");
                await waitFor(async () => (await session.floatingPopupWindows()).length === 0, {
                    description: "the floating popup to close"
                });
            } finally {
                await session.setAlwaysOpenFloatingPopup(false);
            }
        });

        it("still uses the toolbar popup in a normal window when the setting is off", async () => {
            await session.connectVault({ features: V2, databases: twoMatchVault() });
            const login = await session.openLoginPage("/login");
            await login.bringToFront();
            await waitFor(async () => (await session.contextMenuItems()).some(i => i.id === "matchedLogin-0-1"), {
                description: "the page's matches to reach the background"
            });
            const before = await session.openPopupOutcome();
            await session.clearWindowsCreateCalls();

            await clickFieldIcon(login, "#password");

            await waitFor(async () => (await session.openPopupOutcome()).openPopup.length > before.openPopup.length, {
                description: "chrome.action.openPopup to be called"
            });
            await waitForCards(2);
            expect(await session.windowsCreateCalls()).toEqual([]);
            expect(await session.floatingPopupWindows()).toEqual([]);
        });
    });
});
