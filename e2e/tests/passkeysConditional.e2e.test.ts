import { randomBytes } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    ConsentWindow,
    base64url,
    consentWindowCount,
    createPasskeyVia,
    openSiteOn,
    passkeyRpcsSince,
    setPasskeysEnabled,
    wrapperInstalled,
    type SiteResult
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";

// PASSKEYS_PLAN 4.3 / F3 part B: a conditional sign-in. The page's username field has autocomplete "username webauthn"
// and starts a conditional get on load (passkeySite.ts, /conditional). Kee offers its credential through the field
// icon: a trusted click on the icon opens the consent window, and Kee's answer settles the page's own call.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
// A conditional call waits for the user, so the page's own timeout is long (the browser's timeout would end it first).
const LONG_TIMEOUT_MS = 120000;

describe.skipIf(!browserAvailable())("F3: conditional sign-in through the Kee field icon", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;

    const nextHost = () => `c${++hostSeq}.localhost`;

    beforeAll(async () => {
        session = await E2ESession.start();
        site = await startPasskeySite();
    }, 120000);

    afterAll(async () => {
        await site?.close();
        await session?.close();
    });

    beforeEach(async () => {
        await session.connectVault({ features: PASSKEY_FEATURES, databases: passkeyVault() });
        await setPasskeysEnabled(session, true);
    });

    afterEach(async () => {
        await session.endTest();
    });

    // The options of the page's conditional call. The RP ID is the page's own host (a call Kee and the browser both handle).
    function conditionalSpec(host: string, extra: Record<string, unknown> = {}) {
        return { rpId: host, challenge: base64url(randomBytes(32)), timeout: LONG_TIMEOUT_MS, ...extra };
    }

    // Opens the sign-in page on the host, in the given tab (or a new one). Its conditional call starts on load.
    async function openSignIn(host: string, spec: Record<string, unknown>, tab?: Page): Promise<Page> {
        const query = encodeURIComponent(JSON.stringify(spec));
        const url = `${site.origin(host)}/conditional?spec=${query}`;
        let page: Page;
        if (tab) {
            // The same tab keeps the registration's public key (sessionStorage), so the page can check the assertion.
            await tab.goto(url, { waitUntil: "domcontentloaded" });
            page = tab;
        } else {
            page = await session.openUrl(url);
        }
        // The page starts its call only while it is visible and focused (passkeySite.ts), as a user would have it.
        await page.bringToFront();
        await waitFor(() => wrapperInstalled(page), { description: "Kee's passkey wrapper on the sign-in page" });
        return page;
    }

    // Whether the Kee icon is drawn in the username field.
    async function iconShown(page: Page): Promise<boolean> {
        return page.$eval("#user", el => (el as HTMLElement).style.getPropertyValue("background-image").includes("data:image"));
    }

    async function waitForIcon(page: Page): Promise<void> {
        await waitFor(() => iconShown(page), { description: "the Kee icon in the username field" });
    }

    // A trusted click at the icon, the right-hand edge of the field (as a user clicks it).
    async function clickIcon(page: Page): Promise<void> {
        const box = await page.$eval("#user", (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x - 8, box.y);
    }

    // The page's own call result (window.__result, set by the site's runGet), or null while it is still waiting.
    function pageResult(page: Page): Promise<SiteResult | null> {
        return page.evaluate(() => (window as any).__result ?? null);
    }

    // A passkey on this host, registered through the consent window on a tab of the host's own page. The tab is
    // returned, so the sign-in page can be opened in it.
    async function registerOn(host: string): Promise<{ tab: Page; rawId: string }> {
        const tab = await openSiteOn(session, site, host);
        const rawId = await createPasskeyVia(session, tab, host);
        return { tab, rawId };
    }

    it("F3 (1): with a Kee passkey, the icon appears; a trusted click opens consent; approval settles the page's call with Kee's credential", async () => {
        const host = nextHost();
        const { tab, rawId } = await registerOn(host);
        const spec = conditionalSpec(host);
        const page = await openSignIn(host, spec, tab);
        await waitForIcon(page);

        const before = session.mock.methodsCalled().length;
        await clickIcon(page);
        const consent = await ConsentWindow.next(session);
        await consent.waitForText("Sign in");
        await consent.approve();

        await waitFor(async () => (await pageResult(page)) !== null, { description: "the sign-in call to settle" });
        const result = (await pageResult(page))!;
        expect(result.resolved).toBe(true);
        expect(result.id).toBe(rawId);
        expect(result.type).toBe("public-key");
        // The assertion was made by the stored passkey, and the page's own check of the signature passed.
        expect(passkeyRpcsSince(session, before)).toContain("GetPasskeyAssertion");
        // The mock is the server: it saw the assertion request for this site, for the credential the page received.
        const asserted = session.mock.callsTo("GetPasskeyAssertion").at(-1)?.params as unknown[];
        expect(asserted[0]).toMatchObject({ rpId: host, origin: site.origin(host) });
        expect(result.id).toBe(rawId);
        expect(result.reasons).toEqual([]);
        expect(result.ok).toBe(true);
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close" });
    });

    it("F3 (2): Cancel returns to listening: the icon stays, and a second click opens consent again", async () => {
        const host = nextHost();
        const { tab } = await registerOn(host);
        const page = await openSignIn(host, conditionalSpec(host), tab);
        await waitForIcon(page);

        await clickIcon(page);
        const first = await ConsentWindow.next(session);
        await first.waitForText("Sign in");
        await first.cancel();

        await quietWindow(500);
        expect(await iconShown(page)).toBe(true);
        expect(await pageResult(page)).toBeNull();

        await clickIcon(page);
        const second = await ConsentWindow.next(session);
        await second.waitForText("Sign in");
        await second.cancel();
        expect(await pageResult(page)).toBeNull();
    });

    it("F3 (3): when the page aborts its signal, the icon goes and a click opens nothing", async () => {
        const host = nextHost();
        const { tab } = await registerOn(host);
        const page = await openSignIn(host, conditionalSpec(host, { abortAfterMs: 6000 }), tab);
        await waitForIcon(page);

        await waitFor(async () => (await pageResult(page)) !== null, { description: "the page's call to abort" });
        const result = (await pageResult(page))!;
        expect(result.resolved).toBe(false);
        expect(result.name).toBe("AbortError");
        await waitFor(async () => !(await iconShown(page)), { description: "the Kee icon to go once the page aborted" });

        await clickIcon(page);
        await quietWindow(1500);
        expect(consentWindowCount(session)).toBe(0);
    });

    it("F3 (4): with no Kee passkey for the site there is no icon, and the page's call stays pending", async () => {
        const host = nextHost();
        const page = await openSignIn(host, conditionalSpec(host));
        await quietWindow(2000);
        expect(await iconShown(page)).toBe(false);
        expect(await pageResult(page)).toBeNull();

        await clickIcon(page);
        await quietWindow(1000);
        expect(consentWindowCount(session)).toBe(0);
        expect(await pageResult(page)).toBeNull();
    });

    it("F3 (5): navigating away ends the request: no later database change searches for it", async () => {
        const host = nextHost();
        const { tab } = await registerOn(host);
        const page = await openSignIn(host, conditionalSpec(host), tab);
        await waitForIcon(page);

        // Positive control: while the request listens, a database change looks for its credentials again.
        const listening = session.mock.methodsCalled().length;
        session.signal(4);
        await waitFor(async () => passkeyRpcsSince(session, listening).includes("FindPasskeys"), {
            description: "the listening request to search again after a database change"
        });

        await page.goto(`${site.origin(host)}/`, { waitUntil: "domcontentloaded" });
        await quietWindow(500);
        const after = session.mock.methodsCalled().length;
        session.signal(4);
        await quietWindow(1500);
        expect(passkeyRpcsSince(session, after)).not.toContain("FindPasskeys");
    });
});
