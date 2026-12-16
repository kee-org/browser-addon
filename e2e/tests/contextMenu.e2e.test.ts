import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE, reorderedTwoMatchVault, twoMatchVault } from "../mock/fixtures";
import { LOGIN_PORT } from "../mock/loginSite";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The right-click menu's matched entries (src/background/commands.ts, contextMenuItems.ts,
// contextMenuScheduler.ts). The browser's own menu cannot be opened from a test, so the test reads
// what Kee asked the browser to show: menuHooks.ts records every chrome.contextMenus.create and
// removeAll in the STAGED background, so the recorded list is the menu the user would see. Choosing
// an item calls Kee's real onClicked listener (session.clickContextMenuItem), as the browser does.
//
// The two entries that match the login page are alice (Personal login) and carol (Second login).
const NO_MATCH_HOST = "nomatch.example.net";
const CREDENTIALS: Record<string, { username: string; password: string }> = {
    [TWO_MATCH_FIRST_TITLE]: { username: "alice", password: "personal-pass" },
    [TWO_MATCH_SECOND_TITLE]: { username: "carol", password: "second-pass" }
};

describe.skipIf(!browserAvailable())("the context menu lists the entries that match the page", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start({ hostRules: [`MAP ${NO_MATCH_HOST} 127.0.0.1`] });
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    async function menuIds(): Promise<string[]> {
        return (await session.contextMenuItems()).map(i => i.id);
    }

    async function matchedItems(): Promise<{ id: string; title: string | null }[]> {
        return (await session.contextMenuItems()).filter(i => i.id.startsWith("matchedLogin-"));
    }

    // Waits until the menu has `count` matched items, then returns them
    function waitForMatchedItems(count: number, description: string) {
        return waitFor(
            async () => {
                const items = await matchedItems();
                return items.length === count ? items : null;
            },
            { timeout: 5000, description }
        );
    }

    async function fieldValues(page: Page) {
        return {
            username: await page.$eval("#username", el => (el as HTMLInputElement).value),
            password: await page.$eval("#password", el => (el as HTMLInputElement).value)
        };
    }

    it("shows the matched entries of a page without a tab switch or any other trigger, with the fixed items after them", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const login = await session.openLoginPage("/login");

        const items = await waitForMatchedItems(2, "both matched entries in the context menu");
        expect(items.map(i => i.id)).toEqual(["matchedLogin-0-0", "matchedLogin-0-1"]);
        expect(items.map(i => i.title).sort()).toEqual([TWO_MATCH_FIRST_TITLE, TWO_MATCH_SECOND_TITLE].sort());

        // The separator and the two fixed items follow, in that order
        const ids = await menuIds();
        expect(ids.slice(2)).toEqual(["separator1", "detect-forms", "generate-password"]);
        // Several entries match, so nothing was filled
        expect(await fieldValues(login)).toEqual({ username: "", password: "" });
    });

    it("removes the matched entries when the tab navigates to a page with no matches", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const login = await session.openLoginPage("/login");
        await waitForMatchedItems(2, "both matched entries in the context menu");

        await login.goto(`https://${NO_MATCH_HOST}:${LOGIN_PORT}/login`, { waitUntil: "domcontentloaded" });

        await waitForMatchedItems(0, "the matched entries to leave the context menu");
        // The fixed items stay
        expect(await menuIds()).toEqual(["separator1", "detect-forms", "generate-password"]);
    });

    it("fills the second entry's credentials when its menu item is chosen", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const login = await session.openLoginPage("/login");
        const items = await waitForMatchedItems(2, "both matched entries in the context menu");
        const second = items.find(i => i.id === "matchedLogin-0-1");
        const tabId = await session.tabIdOf(login);

        await session.clickContextMenuItem({ menuItemId: "matchedLogin-0-1", frameId: 0 }, tabId);

        // Whichever entry the menu calls item 1 is the one that is filled
        const expected = CREDENTIALS[second.title];
        await waitFor(async () => (await fieldValues(login)).password === expected.password, {
            description: `the credentials of "${second.title}"`
        });
        expect(await fieldValues(login)).toEqual(expected);
    });

    it("fills the entry each item names when Kee's sorted order differs from the page's own order", async () => {
        await session.connectVault({ features: V2, databases: reorderedTwoMatchVault() });
        // Each item is chosen on a fresh page, so the first choice cannot affect the second
        for (const pick of [0, 1]) {
            const login = await session.openLoginPage("/login");
            // This page's own matches must have arrived: the menu can still list the last page's
            await waitFor(
                () => login.$eval("#password", el => (el as HTMLElement).style.backgroundImage.includes("url(")),
                { description: "Kee's icon in the field (the page's matches have arrived)" }
            );
            const items = await waitForMatchedItems(2, "both matched entries in the context menu");
            // The better match is listed first, but it is the page's second entry
            expect(items.map(i => i.title)).toEqual([TWO_MATCH_SECOND_TITLE, TWO_MATCH_FIRST_TITLE]);
            expect(items.map(i => i.id)).toEqual(["matchedLogin-0-1", "matchedLogin-0-0"]);

            const item = items[pick];
            await session.clickContextMenuItem({ menuItemId: item.id, frameId: 0 }, await session.tabIdOf(login));
            const expected = CREDENTIALS[item.title];
            await waitFor(async () => (await fieldValues(login)).password === expected.password, {
                description: `the "${item.title}" credentials to be filled`
            });
            expect(await fieldValues(login)).toEqual(expected);
            await login.close();
        }
    });

    it("fills nothing when an item is chosen on a tab the menu was not built for", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const earlier = await session.openLoginPage("/login");
        await waitForMatchedItems(2, "both matched entries in the context menu");
        // The menu now follows the newer tab, whose page has the same matches
        const later = await session.openLoginPage("/login");
        await waitFor(
            () => later.$eval("#password", el => (el as HTMLElement).style.backgroundImage.includes("url(")),
            { description: "Kee's icon in the newer page's field" }
        );
        await quietWindow(300);

        // As if the menu were shown on the earlier tab before it was rebuilt for it
        await session.clickContextMenuItem({ menuItemId: "matchedLogin-0-0", frameId: 0 }, await session.tabIdOf(earlier));
        await quietWindow(1500);
        expect(await fieldValues(earlier)).toEqual({ username: "", password: "" });
        expect(await fieldValues(later)).toEqual({ username: "", password: "" });
    });

    it("puts the frame in the item ids for a form in an iframe, and fills that frame when the click reports the top frame", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const host = await session.openLoginPage("/framed-login");
        const tabId = await session.tabIdOf(host);
        const iframe = await waitFor(
            async () => (await session.frameIdsOf(tabId)).find(f => f.frameId !== 0 && f.url.endsWith("/login")),
            { description: "the iframe to be a frame of the tab" }
        );

        const items = await waitForMatchedItems(2, "the iframe's matched entries in the context menu");
        expect(items.map(i => i.id)).toEqual([`matchedLogin-${iframe.frameId}-0`, `matchedLogin-${iframe.frameId}-1`]);

        // Right-clicking somewhere else on the page makes the browser report the top frame (0) in
        // info.frameId, but the item belongs to the iframe's entries and fills the iframe's form
        await session.clickContextMenuItem({ menuItemId: items[1].id, frameId: 0 }, tabId);

        const frame = host.frames().find(f => f.url().endsWith("/login") && f !== host.mainFrame());
        const read = () =>
            frame.evaluate(() => ({
                username: (document.querySelector("#username") as HTMLInputElement).value,
                password: (document.querySelector("#password") as HTMLInputElement).value
            }));
        const expected = CREDENTIALS[items[1].title];
        await waitFor(async () => (await read()).password === expected.password, {
            description: `the iframe's form to be filled with "${items[1].title}"`
        });
        expect(await read()).toEqual(expected);
    });

    it("lists the matches of a sign-in popup window's page when that window is focused, and fills that page", async () => {
        await session.connectVault({ features: V2, databases: twoMatchVault() });
        const opener = await session.openLoginPage("/opener");
        // The opener page has no login form, so no entries
        await quietWindow(500);
        expect(await matchedItems()).toEqual([]);

        const signin = await session.openSigninWindow(opener);
        const tabId = await session.tabIdOf(signin);
        // No toolbar in this window: the menu is the way to fill it
        expect(await session.windowTypeOfTab(tabId)).toBe("popup");
        await signin.bringToFront();

        const items = await waitForMatchedItems(2, "the sign-in window's matched entries in the context menu");
        expect(items.map(i => i.id)).toEqual(["matchedLogin-0-0", "matchedLogin-0-1"]);

        await session.clickContextMenuItem({ menuItemId: "matchedLogin-0-0", frameId: 0 }, tabId);
        const expected = CREDENTIALS[items[0].title];
        await waitFor(async () => (await fieldValues(signin)).password === expected.password, {
            description: "the sign-in window's form to be filled"
        });
        expect(await fieldValues(signin)).toEqual(expected);
    });
});
