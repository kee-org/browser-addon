import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { createHash, X509Certificate } from "crypto";
import { join } from "path";
import type { Page, Target } from "puppeteer-core";
import { afterAll, beforeAll, describe, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_CUSTOM_PASSWORD_PROFILE, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { captureScreenRect } from "./screen";
import { MARKETING_HOSTS, marketingHostRules } from "./marketingSite";
import { loadDemoVault } from "./demo";
import { MARKETING_STAGE_DIR, RAW_ADDON_DIR } from "./paths";
import { MarketingSite } from "./marketingSite";
import { CERT_DIR } from "../harness/paths";

// Raw captures of the add-on for the store images (kee-marketing/MARKETING_SCREENSHOTS_PLAN_ADDON.md, section D).
// Real Edge window on a private X server (see run.sh): the browser is headed, the popup is the real
// action popup opened by chrome.action.openPopup(), and every PNG is the window's pixels.
//
// Scenes (MARKETING_SCENES selects some): addon-fill, addon-popup, addon-popup-search, addon-save, addon-generator.

const POPUP_PATH = "/dist/popup/index.html";
const CARDS = "#searchPanel > .v-card";
const WANTED = (process.env.MARKETING_SCENES ?? "").split(",").map(s => s.trim()).filter(Boolean);
const wanted = (id: string) => WANTED.length === 0 || WANTED.includes(id);

// Browser window on screen: 1280x800 DIP at device scale factor 2, so the capture is 2560x1600 px.
const DSF = 2;
const SCREEN = { width: 2560, height: 1600 };

describe.skipIf(!browserAvailable() || !process.env.DISPLAY)("marketing: add-on captures", () => {
    let session: E2ESession;
    let sites: MarketingSite;
    const demo = loadDemoVault();
    const shots: string[] = [];

    beforeAll(async () => {
        mkdirSync(RAW_ADDON_DIR, { recursive: true });
        sites = new MarketingSite({
            key: readFileSync(join(CERT_DIR, "key.pem"), "utf8"),
            cert: readFileSync(join(CERT_DIR, "cert.pem"), "utf8")
        });
        await sites.start();
        // The marketing sites use the throwaway certificate. Chromium trusts exactly that key (its SPKI hash),
        // so the address bar shows the normal state instead of "Not secure".
        const spki = createHash("sha256")
            .update(new X509Certificate(readFileSync(join(CERT_DIR, "cert.pem"))).publicKey.export({ type: "spki", format: "der" }))
            .digest("base64");
        session = await E2ESession.start({
            headed: true,
            lang: "en-US",
            ignoreDefaultArgs: ["--enable-automation"],
            hostRules: marketingHostRules(),
            ignoreCertErrors: false,
            vaultInOwnWindow: true,
            profileDir: join(MARKETING_STAGE_DIR, "profile-addon"),
            env: { ...process.env },
            extraArgs: [
                `--ignore-certificate-errors-spki-list=${spki}`,
                "--window-size=1280,800",
                "--window-position=0,0",
                `--force-device-scale-factor=${DSF}`,
                "--disable-infobars",
                "--no-default-browser-check",
                "--disable-gpu",
                "--use-angle=swiftshader",
                "--enable-unsafe-swiftshader",
                "--ozone-platform=x11",
                "--disable-features=Translate,OptimizationHints,MediaRouter"
            ]
        });
        // The scene window: the browser's first tab, sized so that the screen is exactly the window.
        sceneTab = (await session.pages())[0];
        await session.setWindowBounds(sceneTab, { left: 0, top: 0, width: 1280, height: 800 });
        await session.connectVault({
            features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_CUSTOM_PASSWORD_PROFILE],
            databases: [demo.database]
        });
        // The generator's output is fixed, so the frame is the same on every run.
        session.mock.fixedPassword = "Brisk-Harbor-42kR!";
    }, 240000);

    // The tab of the captured window that the scene is about (the other tabs are closed).
    let sceneTab: Page | undefined;

    afterAll(async () => {
        await session?.close();
        await sites?.stop();
    });

    // Captures the browser window (and any popup over it) to raw/addon/<scene>.png.
    async function shot(page: Page, scene: string): Promise<void> {
        // The window is maximized on the private screen, which is exactly the window's size.
        const rect = { x: 0, y: 0, width: SCREEN.width, height: SCREEN.height };
        const out = join(RAW_ADDON_DIR, `${scene}.png`);
        // Give the popup and the page a moment to finish painting.
        await new Promise(r => setTimeout(r, 700));
        captureScreenRect(process.env.DISPLAY!, rect, out);
        shots.push(out);
    }

    function popupTarget(): Target | undefined {
        return session.targets().find((t: Target) => t.url().endsWith(POPUP_PATH));
    }

    // A page laid out at the window's own size (no emulated 800x600 viewport), so that clicks at
    // element coordinates land where the screen shows them.
    // Opens the scene's page as the only tab of the captured window: the mock vault lives in its own
    // (minimized) window, so the window holds the scene's page and nothing else.
    async function openPage(url: string): Promise<Page> {
        // Activating the scene window first, so that a new tab opens in it and not in the vault window.
        if (sceneTab && !sceneTab.isClosed()) await sceneTab.bringToFront();
        const page = await session.openUrl(url);
        await page.setViewport(null);
        await page.bringToFront();
        for (const p of await session.pages()) {
            if (p !== page && p !== session.vault) await p.close().catch(() => undefined);
        }
        sceneTab = page;
        return page;
    }

    async function openActionPopup(page: Page, gesture: boolean): Promise<void> {
        await page.bringToFront();
        const outcome = await session.serviceWorkerEval<string>(
            "chrome.action.openPopup().then(() => \"resolved\", e => \"rejected: \" + e)",
            gesture
        );
        if (outcome !== "resolved") throw new Error(`chrome.action.openPopup() ${outcome}`);
        await waitFor(() => popupTarget(), { description: "the action popup window" });
    }

    async function popupCardTitles(): Promise<string[]> {
        return session.evalInActionPopup<string[]>(
            `Array.from(document.querySelectorAll('${CARDS}')).map(c => (c.querySelector('span.text-truncate')?.textContent ?? '').trim())`
        );
    }

    async function typeInPopup(text: string): Promise<void> {
        const target = await waitFor(() => popupTarget(), { description: "the action popup" });
        const cdp = await target.createCDPSession();
        try {
            await cdp.send("Runtime.evaluate", {
                expression: "document.querySelector('#searchBox').focus()",
                userGesture: true
            });
            await cdp.send("Input.insertText", { text });
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    async function closePopup(): Promise<void> {
        await session.closeActionPopups();
        await waitFor(() => !popupTarget(), { description: "the action popup to close" });
    }

    async function dumpPopup(name: string): Promise<void> {
        const text = await session.evalInActionPopup<string>(
            `Array.from(document.querySelectorAll('button, [role=button], input, span, div'))
              .filter(e => e.offsetParent !== null && e.children.length < 3)
              .map(e => [e.tagName, e.getAttribute('aria-label') || '', e.getAttribute('title') || '',
                ((e.placeholder) || e.textContent || '').trim().slice(0, 60),
                typeof e.className === 'string' ? e.className.slice(0, 80) : ''].join(' | '))
              .join(String.fromCharCode(10))`
        );
        writeFileSync(join(MARKETING_STAGE_DIR, `${name}.txt`), text);
    }

    async function popupHas(expression: string): Promise<boolean> {
        return session.evalInActionPopup<boolean>(expression);
    }

    async function clickPopupButton(label: string): Promise<void> {
        await waitFor(
            () =>
                popupHas(`(() => {
                    const wanted = ${JSON.stringify(label.toLowerCase())};
                    const b = Array.from(document.querySelectorAll('button')).find(x => x.offsetParent !== null && !x.disabled && x.textContent.trim().toLowerCase() === wanted);
                    if (!b) return false;
                    b.click();
                    return true;
                })()`),
            { description: `the "${label}" button in the popup` }
        );
    }

    // Opens the password generator from the New password field of the save editor that is open in the popup,
    // with the generated password shown, and captures it.
    async function captureGenerator(page: Page): Promise<void> {
        await dumpPopup("popup-editor");
        // The buttons on the row of the New password field are, from the left: show/hide, the generator (lightning)
        // and delete (FieldEditor.vue), so the generator is the second from the right.
        const clicked = await session.evalInActionPopup<boolean>(`(() => {
            const label = Array.from(document.querySelectorAll('label, div')).find(e => e.offsetParent !== null && e.children.length === 0 && e.textContent.trim() === 'New password');
            const input = label?.closest('.v-input')?.querySelector('input');
            if (!input) return false;
            const r = input.getBoundingClientRect();
            const row = Array.from(document.querySelectorAll('button')).filter(b => {
                const br = b.getBoundingClientRect();
                return b.offsetParent !== null && br.top >= r.top - 20 && br.bottom <= r.bottom + 20 && br.left >= r.right - 4;
            }).sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
            if (row.length < 2) return false;
            row[1].click();
            return true;
        })()`);
        if (!clicked) throw new Error("no generator button next to the New password field; see popup-editor.txt");
        await waitFor(() => popupHas("document.body.innerText.toLowerCase().includes('generat') || document.querySelectorAll('.v-dialog, .v-overlay--active').length > 0"), {
            timeout: 10000,
            description: "the generator to open"
        });
        await new Promise(r => setTimeout(r, 800));
        // Show the generated password: the eye toggle is the button in the row that shows the masked password.
        await session.evalInActionPopup(`(() => {
            const row = Array.from(document.querySelectorAll('div')).find(d => d.offsetParent !== null && /^\\*+$/.test(d.textContent.trim()) && d.querySelector('button'));
            if (!row) return false;
            row.querySelector('button').click();
            return true;
        })()`);
        await new Promise(r => setTimeout(r, 800));
        await dumpPopup("popup-generator");
        if (wanted("addon-generator")) await shot(page, "addon-generator");
    }

    // Presses each visible Cancel (the generator's, then the save editor's), so that later scenes and runs do
    // not open on this unsaved entry.
    async function cancelSave(): Promise<void> {
        for (let i = 0; i < 3; i++) {
            const pressed = await popupHas(`(() => {
                const b = Array.from(document.querySelectorAll('button')).find(x => x.offsetParent !== null && !x.disabled && x.textContent.trim().toLowerCase() === 'cancel');
                if (!b) return false;
                b.click();
                return true;
            })()`).catch(() => false);
            if (!pressed) return;
            await new Promise(r => setTimeout(r, 600));
        }
    }

    it("addon-fill: the field icon opens the account picker", async () => {
        if (!wanted("addon-fill")) return;
        const page = await openPage("https://northwind-mail.example/signin");
        await waitFor(async () => (await page.$("#password")) !== null, { description: "the sign-in form" });
        await new Promise(r => setTimeout(r, 1500));
        // A real (trusted) click on the Kee icon at the right edge of the password field.
        const box = await page.$eval("#password", (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x - 16, box.y);
        let how = "field icon";
        try {
            await waitFor(async () => popupTarget() !== undefined, { timeout: 5000, description: "the picker" });
        } catch {
            // The icon click did not open the picker: open the same picker from the toolbar instead.
            how = "chrome.action.openPopup fallback";
            await openActionPopup(page, false);
        }
        await waitFor(async () => (await popupCardTitles()).length >= 2, { description: "both Northwind accounts in the picker" });
        console.log("addon-fill picker opened by:", how);
        await shot(page, "addon-fill");
        await closePopup();
    }, 120000);

    it("addon-popup and addon-popup-search: the toolbar popup over the sign-in page", async () => {
        if (!wanted("addon-popup") && !wanted("addon-popup-search")) return;
        const page = await openPage("https://northwind-mail.example/signin");
        await openActionPopup(page, false);
        await waitFor(async () => (await popupCardTitles()).length >= 2, { description: "the matches in the popup" });
        await dumpPopup("popup-matches");
        if (wanted("addon-popup")) await shot(page, "addon-popup");
        // "mail" matches the entries for this site (both Northwind Mail accounts, by title) and entries for other
        // sites whose username is a Northwind Mail address, so the image shows both sections of the results.
        await typeInPopup("mail");
        await waitFor(
            async () => {
                const titles = await popupCardTitles();
                return titles.includes("Northwind Mail (work)") && titles.includes("Brightboard");
            },
            { description: "search results for mail, for this site and for other sites" }
        );
        await dumpPopup("popup-search");
        if (wanted("addon-popup-search")) await shot(page, "addon-popup-search");
        await closePopup();
    }, 180000);

    it("addon-save and addon-generator: the save editor after a sign-up, and its password generator", async () => {
        if (!wanted("addon-save") && !wanted("addon-generator")) return;
        const page = await openPage("https://fernhill-notes.example/signup");
        await page.type("#name", "Sam Harper");
        await page.type("#email", "sam.harper@fernhill-notes.example");
        await page.type("#new-password", "Calm-Harbor-Lantern-27");
        await page.type("#confirm-password", "Calm-Harbor-Lantern-27");
        await Promise.all([
            page.waitForNavigation({ waitUntil: "domcontentloaded" }),
            page.click("#signup-form button[type=submit]")
        ]);
        await openActionPopup(page, false);
        await waitFor(() => popupHas("!!document.querySelector('button.pulse-button')"), {
            timeout: 20000,
            description: "the save button of the submitted sign-up"
        });
        await new Promise(r => setTimeout(r, 800));
        await dumpPopup("popup-save-0");
        await session.evalInActionPopup("document.querySelector('button.pulse-button').click()");
        if (await popupHas("Array.from(document.querySelectorAll('button')).some(x => x.textContent.trim() === 'Next' && x.offsetParent !== null)")) {
            await clickPopupButton("Next");
        }
        // The first screen of the save editor: the new entry's title, username and password, taken from the
        // submitted sign-up (the save location comes after NEXT and is not shown).
        await waitFor(() => popupHas("document.body.innerText.includes('Full name') || document.body.innerText.includes('Email address')"), {
            description: "the save editor"
        });
        await new Promise(r => setTimeout(r, 800));
        await dumpPopup("popup-save-1");
        if (wanted("addon-save")) await shot(page, "addon-save");
        // The generator, opened from the same editor.
        if (wanted("addon-generator")) await captureGenerator(page);
        await cancelSave();
        if (popupTarget()) await closePopup();
    }, 180000);

    afterAll(() => {
        if (shots.length) console.log("Marketing captures:\n  " + shots.join("\n  "));
    });
});
