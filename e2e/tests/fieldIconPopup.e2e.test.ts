import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { PERSONAL_CUSTOM_ICON, defaultVault } from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The Kee icon at the right-hand edge of a matched field (src/page/keeFieldIcon.ts). A trusted click on
// it makes the background open the toolbar popup with that frame's matches, the first one focused
// (src/background/matchesLaunch.ts and KF.showMatchesInPopup). The popup is the action popup that
// chrome.action.openPopup() opens, so it is driven with session.evalInActionPopup, as in
// generatorPopup.e2e.test.ts. The matched entries are the cards directly under #searchPanel.
const POPUP_CARDS = "#searchPanel > .v-card";

describe.skipIf(!browserAvailable())("Kee field icon opens the popup with the matches", () => {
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

    // Clicks the Kee icon at the right-hand edge of the field, with a real (trusted) mouse click.
    async function clickFieldIcon(login: Page, selector: string): Promise<void> {
        const box = await login.$eval(selector, (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await login.mouse.click(box.x - 8, box.y);
    }

    function popupCardCount(): Promise<number> {
        return session.evalInActionPopup<number>(`document.querySelectorAll('${POPUP_CARDS}').length`);
    }

    async function waitForPopupCards(): Promise<void> {
        await waitFor(async () => (await popupCardCount()) > 0, {
            description: "the matched entries in the popup"
        });
    }

    it("lists the matched entry, with its icon, username and title, and focuses it when the field's Kee icon is clicked", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await login.$eval("#password", (e: any) => e.value)) === "personal-pass", {
            description: "autofill from the matched entry"
        });

        await clickFieldIcon(login, "#password");
        await waitForPopupCards();

        const cards = await session.evalInActionPopup<{ title: string; username: string; html: string }[]>(
            `Array.from(document.querySelectorAll('${POPUP_CARDS}')).map(card => ({
                title: (card.querySelector('span.text-truncate')?.textContent ?? '').trim(),
                username: (card.querySelector('.text-body-small')?.textContent ?? '').trim(),
                html: card.innerHTML
            }))`
        );
        // Only the matched entry of this frame is listed
        expect(cards).toHaveLength(1);
        expect(cards[0].title).toBe("Personal login");
        expect(cards[0].username).toBe("alice");
        expect(cards[0].html).toContain(PERSONAL_CUSTOM_ICON);

        // The first matched entry has the keyboard focus
        await waitFor(
            () =>
                session.evalInActionPopup<boolean>(
                    `document.activeElement === document.querySelector('${POPUP_CARDS}')`
                ),
            { description: "the first matched entry to have keyboard focus" }
        );

        // The popup never holds the password in its markup; it is only copied on request.
        expect(
            await session.evalInActionPopup<boolean>("document.documentElement.outerHTML.includes('personal-pass')")
        ).toBe(false);
    });

    it("opens nothing for a click that page script dispatches on the field", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await login.$eval("#password", (e: any) => e.value)) === "personal-pass", {
            description: "autofill from the matched entry"
        });
        const opened = (await session.openPopupOutcome()).openPopup.length;

        // The same position as the icon, but the event is not trusted
        await login.$eval("#password", (el: Element) => {
            const r = el.getBoundingClientRect();
            el.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    clientX: r.left + r.width - 8,
                    clientY: r.top + r.height / 2
                })
            );
        });
        await quietWindow(1500);

        expect(session.browserTargetUrls().some(u => u.endsWith("/dist/popup/index.html"))).toBe(false);
        expect((await session.openPopupOutcome()).openPopup.length).toBe(opened);
    });
});
