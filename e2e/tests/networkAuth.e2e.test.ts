import { readFileSync } from "fs";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ElementHandle, Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { REPO_ROOT } from "../harness/paths";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { LOGIN_ORIGIN } from "../mock/loginSite";
import { httpAuthVault } from "../mock/fixtures";

// Network (HTTP Basic) auth. The login site's /auth/basic page asks for alice / right-pass in the realm
// "Kee test realm". Kee answers the challenge from the vault, asks the user in a chooser window, or lets
// the user type a login and save it.
//
// Each test starts its own browser. Chromium caches the Basic credentials it was given and sends them
// again to the same realm and directory without a challenge, so a login accepted in one test would stop
// the next test's chooser from appearing. The session is therefore per test, not per file.
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];
const AUTH_PATH = "/auth/basic";
const AUTH_URL = `${LOGIN_ORIGIN}${AUTH_PATH}`;

// Shown in the chooser when the login Kee sent was refused (the text of the English locale).
const MESSAGES = JSON.parse(readFileSync(join(REPO_ROOT, "_locales/en/messages.json"), "utf8"));
const REJECTED_TEXT: string = MESSAGES.network_auth_rejected.message;

const TWO_LOGINS = [
    { title: "Alice login", username: "alice", password: "right-pass" },
    { title: "Bob login", username: "bob", password: "other-pass" }
];

// Starts loading the auth page without waiting for it: the request blocks until the chooser answers.
// The navigation is allowed to fail (the browser may give up on a login it was refused), so its
// rejection is caught here.
async function openAuthPage(session: E2ESession): Promise<Page> {
    const page = await session.newTab();
    void page.goto(AUTH_URL, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    return page;
}

// The dialog only enables its choices after it has been visible and focused for 750 ms, and the
// background ignores decisions in its first 500 ms. Bring it to the front and wait past both.
async function readyDialog(dialog: Page): Promise<void> {
    await dialog.bringToFront();
    await quietWindow(1500);
}

// The dialog's visible text, with runs of whitespace collapsed.
async function dialogText(dialog: Page): Promise<string> {
    const text = await dialog.evaluate(() => document.body.textContent ?? "");
    return text.replace(/\s+/g, " ");
}

// Waits for a chooser window that shows the rejected-login alert and returns it.
function waitForRejectedAlert(session: E2ESession): Promise<Page> {
    return waitFor(
        async () => {
            for (const window of await session.networkAuthWindows()) {
                if ((await dialogText(window)).includes(REJECTED_TEXT)) return window;
            }
            return null;
        },
        { timeout: 15000, description: "a network login window that shows the rejected-login alert" }
    );
}

// Clicks the chooser card whose text contains `needle`, with a real mouse click.
async function chooseCard(dialog: Page, needle: string): Promise<void> {
    const card = await waitFor(
        async () => {
            const handle = await dialog.evaluateHandle(
                (text: string) =>
                    Array.from(document.querySelectorAll<HTMLElement>(".kee-network-auth-row")).find(el =>
                        (el.textContent ?? "").includes(text)
                    ) ?? null,
                needle
            );
            return handle.asElement() as ElementHandle<HTMLElement> | null;
        },
        { description: `a chooser card containing "${needle}"` }
    );
    await card.click();
}

// Types a login into the chooser's own form, the way a user does.
async function typeLogin(dialog: Page, username: string, password: string): Promise<void> {
    await dialog.waitForSelector("input[name=kee-network-auth-username]", { timeout: 15000 });
    await dialog.type("input[name=kee-network-auth-username]", username);
    await dialog.type("input[name=kee-network-auth-password]", password);
}

describe.skipIf(!browserAvailable())("network (HTTP) auth", () => {
    let session: E2ESession | undefined;

    beforeEach(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterEach(async () => {
        if (!session) return;
        try {
            await session.endTest();
        } finally {
            await session.close();
            session = undefined;
        }
    });

    it("answers with the one matching login when auto-answer is on, and shows no window", async () => {
        await session.setNetworkAuthAutoSubmit(true);
        await session.connectVault({
            features: V2,
            databases: httpAuthVault([{ title: "Alice login", username: "alice", password: "right-pass" }])
        });
        const page = await openAuthPage(session);

        await page.waitForSelector("#authorised", { timeout: 15000 });
        expect(await page.$eval("#authorised", el => el.textContent)).toBe("Authorised as alice");
        expect(session.login.authAttempts(AUTH_PATH)).toBe(1);
        expect(session.login.authUsernames(AUTH_PATH)).toEqual(["alice"]);
        expect(session.networkAuthWindowsSeen(), "no chooser window appeared").toBe(0);
    });

    it("does not answer again with a login the site refused, and shows the rejected alert instead", async () => {
        await session.setNetworkAuthAutoSubmit(true);
        await session.connectVault({
            features: V2,
            databases: httpAuthVault([{ title: "Alice login", username: "alice", password: "wrong-pass" }])
        });
        await openAuthPage(session);

        const dialog = await session.waitForNetworkAuthWindow();
        await waitFor(async () => (await dialogText(dialog)).includes(REJECTED_TEXT), {
            description: "the rejected-login alert in the chooser"
        });

        // Kee must not loop: the same wrong login is sent once. The page's navigation is still waiting
        // for the challenge to be answered, so its document cannot be queried here.
        await quietWindow(2000);
        expect(session.login.authAttempts(AUTH_PATH)).toBe(1);
        expect(session.networkAuthWindowCount()).toBe(1);
    });

    it("lets the user choose a login from the chooser, then closes the window", async () => {
        await session.connectVault({ features: V2, databases: httpAuthVault(TWO_LOGINS) });
        const page = await openAuthPage(session);

        const dialog = await session.waitForNetworkAuthWindow();
        await readyDialog(dialog);
        expect(await dialog.$$(".kee-network-auth-row")).toHaveLength(2);

        await chooseCard(dialog, "alice");
        await page.waitForSelector("#authorised", { timeout: 15000 });
        await waitFor(() => session.networkAuthWindowCount() === 0, {
            description: "the chooser window to close"
        });
        expect(session.login.authUsernames(AUTH_PATH)).toEqual(["alice"]);
    });

    it("gives the browser's own prompt on Escape, and sends no login", async () => {
        await session.connectVault({ features: V2, databases: httpAuthVault(TWO_LOGINS) });
        await openAuthPage(session);

        const dialog = await session.waitForNetworkAuthWindow();
        await readyDialog(dialog);
        // The window closes on keydown, so the keyup that press() sends next can find it gone.
        await dialog.keyboard.down("Escape");

        await waitFor(() => session.networkAuthWindowCount() === 0, {
            description: "the chooser window to close after Escape"
        });
        expect(session.login.authAttempts(AUTH_PATH)).toBe(0);
    });

    it("saves a login typed in the chooser once the site accepts it", async () => {
        await session.connectVault({ features: V2, databases: httpAuthVault([]) });
        const page = await openAuthPage(session);

        const dialog = await session.waitForNetworkAuthWindow();
        await readyDialog(dialog);
        await typeLogin(dialog, "alice", "right-pass");
        // "Save in ..." is ticked by default.
        expect(await dialog.$eval("form input[type=checkbox]", el => (el as HTMLInputElement).checked)).toBe(true);
        await dialog.click("form button[type=submit]");

        await page.waitForSelector("#authorised", { timeout: 15000 });
        const call = await waitFor(() => session.mock.callsTo("AddEntry")[0], {
            description: "AddEntry for the typed login"
        });
        await quietWindow(1000);
        expect(session.mock.callsTo("AddEntry")).toHaveLength(1);

        const [dto] = call.params as any[];
        expect(dto.urls).toEqual([LOGIN_ORIGIN]);
        expect(dto.fields.find((f: any) => f.valuePath === "UserName").value).toBe("alice");
    });

    it("does not save a typed login the site refuses, and asks again", async () => {
        await session.connectVault({ features: V2, databases: httpAuthVault([]) });
        await openAuthPage(session);

        const dialog = await session.waitForNetworkAuthWindow();
        await readyDialog(dialog);
        await typeLogin(dialog, "alice", "nope");
        await dialog.click("form button[type=submit]");

        await waitForRejectedAlert(session);
        await quietWindow(2000);
        expect(session.mock.callsTo("AddEntry")).toHaveLength(0);
    });
});
