import { mkdirSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import puppeteer, { Browser, Page, Target } from "puppeteer-core";
import { findChrome } from "./chrome";
import { CERT_DIR, PROFILES_DIR, STAGED_EXTENSION_DIR } from "./paths";
import { waitFor } from "./waitFor";
import { clickButton, hasButton } from "./popupDriver";
import {
    FEATURE_DTO_V2_R2,
    KeeVaultMock,
    VAULT_HOST,
    VAULT_ORIGIN
} from "../mock/keeVaultMock";
import { LOGIN_HOST, LOGIN_ORIGIN, LoginSite } from "../mock/loginSite";
import type { MockDatabase } from "../mock/vaultModel";
import type { TlsMaterial } from "../mock/tls";

export interface StartOptions {
    // Browser UI language, for example "de". Defaults to en-US.
    lang?: string;
    // Shows the browser window (default: E2E_HEADED=1). Used by the marketing capture.
    headed?: boolean;
    // Extra command-line switches for the browser (after the harness's own).
    extraArgs?: string[];
    // Default switches Puppeteer adds that should not be passed (for example --enable-automation).
    ignoreDefaultArgs?: string[];
    // Extra host-resolver rules (MAP ...), after the mock hosts.
    hostRules?: string[];
    // Environment for the browser process (default: this process's environment).
    env?: NodeJS.ProcessEnv;
    // Scratch directory for the browser profile (default: a fresh one under the staging folder).
    profileDir?: string;
    // Without --ignore-certificate-errors (the marketing capture trusts its site by SPKI instead, so no
    // "unsupported flag" bar is shown). Default: true.
    ignoreCertErrors?: boolean;
    // Puts the mock Kee Vault page in its own window, minimized, so that it is not in the captured tabs.
    vaultInOwnWindow?: boolean;
}

export interface VaultSetup {
    // Features the mock Kee Vault advertises. Defaults to BASE_FEATURES.
    features?: string[];
    // Databases the mock serves. Defaults to defaultVault().
    databases?: MockDatabase[];
    // The Kee settings stored in the vault. Omitted: the vault does not sync settings.
    addonSettings?: KeeVaultMock["addonSettings"];
    // The vault starts locked (see KeeVaultMock.locked and settingsKnown)
    locked?: boolean;
    settingsKnown?: boolean;
}

// The part of the popup's Pinia state that the tests read (see src/store/KeeState.ts).
export interface PopupState {
    KeePassDatabases: any[];
    searchResults: any[] | null;
    currentSearchTerm: string | null;
    connected: boolean;
    // True when the page the user submitted has data the popup can offer to save.
    hasSubmittedData: boolean;
}

const POPUP_PATH = "/dist/popup/index.html";
const SETTINGS_PATH = "/dist/settings/index.html";

// The expiredEntriesMode in the stored configuration, read from the extension page's storage. The
// configuration is split into pages (see ConfigManager.save).
async function storedExpiredEntriesMode(page: Page): Promise<string | null> {
    return storedConfigValue(page, "expiredEntriesMode") as Promise<string | null>;
}

// One setting of the stored configuration, or null when it is not stored.
async function storedConfigValue(page: Page, key: string): Promise<unknown> {
    return page.evaluate(async (name: string) => {
        const count = (await chrome.storage.local.get("keeConfigPageCount"))["keeConfigPageCount"] as number;
        if (!count) return undefined;
        let text = "";
        for (let i = 0; i < count; i++) {
            text += (await chrome.storage.local.get("keeConfigPage" + i))["keeConfigPage" + i] ?? "";
        }
        try {
            return JSON.parse(text)[name] ?? null;
        } catch {
            return undefined;
        }
    }, key);
}
const TARGET_TYPES_TO_WATCH = ["page", "service_worker", "worker", "background_page"];

// The network (HTTP) auth chooser window, which the background opens for an auth challenge.
const NETWORK_AUTH_PAGE = "/dist/dialogs/NetworkAuth.html";
function isNetworkAuthUrl(url: string): boolean {
    return url.includes(NETWORK_AUTH_PAGE);
}

// One browser, the mock Kee Vault and the login site, for the lifetime of one test file.
// Create it in beforeAll and close it in afterAll. Between tests, use connectVault() (which
// resets the mock) and endTest() (which closes test tabs and fails on unexpected errors).
export class E2ESession {
    readonly mock: KeeVaultMock;
    readonly login: LoginSite;
    // Uncaught exceptions in any extension or test page. Failing these is deliberate.
    readonly errors: string[] = [];
    // console.error output from the same contexts. Reported on failure, not failing by itself.
    readonly consoleErrors: string[] = [];
    extensionId = "";

    private browser: Browser | null = null;
    private lang = "en-US";
    private startOptions: StartOptions = {};
    private vaultPage: Page | null = null;
    private profileDir = "";
    // Every network auth chooser window this browser has had, open or closed.
    private readonly networkAuthTargetsSeen = new Set<Target>();

    private constructor(tls: TlsMaterial) {
        this.mock = new KeeVaultMock(tls);
        this.login = new LoginSite(tls);
    }

    static async start(options: StartOptions = {}): Promise<E2ESession> {
        const chrome = findChrome();
        if (!chrome) throw new Error("No Chrome or Chromium found. Set CHROME_PATH.");
        const session = new E2ESession(loadTls());
        session.lang = options.lang ?? "en-US";
        session.startOptions = options;
        try {
            await session.mock.start();
            await session.login.start();
            await session.launch(chrome.path);
        } catch (e) {
            await session.close();
            throw e;
        }
        return session;
    }

    private async launch(executablePath: string): Promise<void> {
        const options = this.startOptions;
        const headed = options.headed ?? process.env.E2E_HEADED === "1";
        this.profileDir = options.profileDir ?? join(PROFILES_DIR, `profile-${Date.now()}-${process.pid}`);
        mkdirSync(this.profileDir, { recursive: true });

        this.browser = await puppeteer.launch({
            executablePath,
            // Pipe transport: no DevTools port is opened on the network.
            pipe: true,
            headless: !headed,
            enableExtensions: true,
            userDataDir: this.profileDir,
            dumpio: process.env.E2E_DEBUG_BROWSER === "1",
            ...(options.ignoreDefaultArgs ? { ignoreDefaultArgs: options.ignoreDefaultArgs } : {}),
            ...(options.env ? { env: options.env } : {}),
            args: [
                // Needed when the sandbox is unavailable (containers, CI). Test-only browser.
                "--no-sandbox",
                "--no-first-run",
                "--no-default-browser-check",
                `--lang=${this.lang}`,
                `--host-resolver-rules=${[
                    `MAP ${VAULT_HOST} 127.0.0.1`,
                    `MAP ${LOGIN_HOST} 127.0.0.1`,
                    ...(options.hostRules ?? [])
                ].join(", ")}`,
                ...(options.ignoreCertErrors === false ? [] : ["--ignore-certificate-errors"]),
                // Background tabs must keep running timers. The extension's polling and the
                // mock's ping depend on them.
                "--disable-background-timer-throttling",
                "--disable-renderer-backgrounding",
                "--disable-backgrounding-occluded-windows",
                ...(options.extraArgs ?? [])
            ]
        });

        this.browser.on("targetcreated", target => {
            this.noteNetworkAuthTarget(target);
            void this.watchTarget(target);
        });
        this.browser.on("targetchanged", target => this.noteNetworkAuthTarget(target));
        for (const target of this.browser.targets()) void this.watchTarget(target);

        this.extensionId = await this.browser.installExtension(STAGED_EXTENSION_DIR);
        await waitFor(
            () =>
                this.browser
                    .targets()
                    .find(
                        t =>
                            t.type() === "service_worker" &&
                            t.url().startsWith(`chrome-extension://${this.extensionId}/`)
                    ),
            { timeout: 30000, description: "the extension service worker to start" }
        );
    }

    // A target's URL is only final once it has navigated, so the chooser is noted on creation and on change.
    private noteNetworkAuthTarget(target: Target): void {
        if (isNetworkAuthUrl(target.url())) this.networkAuthTargetsSeen.add(target);
    }

    // Records uncaught exceptions and console errors for every page and worker in the browser.
    private async watchTarget(target: Target): Promise<void> {
        if (!TARGET_TYPES_TO_WATCH.includes(target.type())) return;
        let cdp;
        try {
            cdp = await target.createCDPSession();
        } catch {
            return; // target closed before we could attach
        }
        const where = () => `[${target.type()} ${target.url()}]`;
        cdp.on("Runtime.exceptionThrown", (ev: any) => {
            const details = ev.exceptionDetails ?? {};
            const message = details.exception?.description ?? details.text ?? "unknown exception";
            const location = details.url ? ` at ${details.url}:${details.lineNumber}` : "";
            this.errors.push(`${where()} ${message}${location}`);
        });
        cdp.on("Runtime.consoleAPICalled", (ev: any) => {
            if (ev.type !== "error") return;
            const text = (ev.args ?? []).map((a: any) => a.value ?? a.description ?? "").join(" ");
            this.consoleErrors.push(`${where()} ${text}`);
        });
        await cdp.send("Runtime.enable").catch(() => undefined);
    }

    // Loads the vault page at the mock origin. It is brought to the front, which the extension
    // needs for signal-driven refreshes in headless Chromium.
    async openVaultPage(): Promise<Page> {
        if (!this.vaultPage || this.vaultPage.isClosed()) {
            this.vaultPage = this.startOptions.vaultInOwnWindow
                ? await this.newMinimizedWindowPage()
                : await this.browser.newPage();
        }
        // The page about to be replaced may have a request from Kee in flight, which the navigation
        // cuts off. That is the harness's doing, so the old page is told not to report it.
        if (this.vaultPage.url().startsWith(VAULT_ORIGIN)) {
            await this.vaultPage
                .evaluate(() => {
                    (window as any).__keeMockLeaving = true;
                })
                .catch(() => undefined);
        }
        await this.vaultPage.goto(`${VAULT_ORIGIN}/`, { waitUntil: "load" });
        if (!this.startOptions.vaultInOwnWindow) await this.vaultPage.bringToFront();
        return this.vaultPage;
    }

    // Resets the mock, applies the setup and loads the vault page. Waits until the extension has
    // fetched the databases and the popup can see them. Returns the vault page.
    async connectVault(setup: VaultSetup = {}): Promise<Page> {
        this.mock.reset();
        if (setup.features) this.mock.features = [...setup.features];
        if (setup.databases) this.mock.databases = setup.databases;
        if (setup.addonSettings) this.mock.addonSettings = setup.addonSettings;
        if (setup.locked) this.mock.locked = true;
        if (setup.settingsKnown === false) this.mock.settingsKnown = false;

        const page = await this.openVaultPage();
        const listMethod = this.mock.features.includes(FEATURE_DTO_V2_R2)
            ? "AllDatabasesAndIcons"
            : "GetAllDatabases";
        await waitFor(() => this.mock.callsTo(listMethod).length > 0, {
            description: `the extension to call ${listMethod}`
        });

        const expected = this.mock.locked ? 0 : this.mock.databases.length;
        const popup = await this.openPopup();
        try {
            await waitFor(
                async () => {
                    const state = await this.popupState(popup);
                    // The search panel only shows once the store reports the connection as up.
                    return state && state.connected && state.KeePassDatabases.length === expected;
                },
                { description: `${expected} database(s) in the extension state, connected` }
            );
            // A test that failed while an entry was being edited leaves that edit in the background
            // (the save state). The popup then opens on the save view, which hides the search box, and
            // every later test fails. Discard it, as a user would, so each test starts clean.
            if (await hasButton(popup, "Cancel")) {
                await clickButton(popup, "Cancel");
                await waitFor(async () => !(await hasButton(popup, "Cancel")), {
                    description: "the leftover save view to be discarded"
                });
            }
        } finally {
            await popup.close();
        }
        if (!this.startOptions.vaultInOwnWindow) await page.bringToFront();
        return page;
    }

    // A page in a new, minimized browser window (not shown on screen, not a tab of the captured window).
    private async newMinimizedWindowPage(): Promise<Page> {
        const cdp = await this.browser.target().createCDPSession();
        const { targetId } = (await cdp.send("Target.createTarget", {
            url: "about:blank",
            newWindow: true,
            background: true
        })) as { targetId: string };
        const target = await this.browser.waitForTarget(
            t => (t as unknown as { _targetId: string })._targetId === targetId,
            { timeout: 15000 }
        );
        const page = await target.page();
        if (!page) throw new Error("The vault window did not give a page");
        const { windowId } = (await cdp.send("Browser.getWindowForTarget", { targetId })) as { windowId: number };
        await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
        await cdp.detach().catch(() => undefined);
        return page;
    }

    // The mock Kee Vault page (null before connectVault).
    get vault(): Page | null {
        return this.vaultPage && !this.vaultPage.isClosed() ? this.vaultPage : null;
    }

    async openLoginPage(path = "/login"): Promise<Page> {
        const page = await this.browser.newPage();
        await page.goto(`${LOGIN_ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
        return page;
    }

    // Opens a blank tab. Use it when the navigation must not be awaited (see openLoginPage).
    async newTab(): Promise<Page> {
        return this.browser.newPage();
    }

    // Opens any URL in a new tab (used for pages other than the login site, such as the test site).
    async openUrl(url: string): Promise<Page> {
        const page = await this.browser.newPage();
        await page.goto(url, { waitUntil: "domcontentloaded" });
        return page;
    }

    // Opens the popup in a tab. The popup renders from the same Pinia store the extension keeps in sync.
    async openPopup(): Promise<Page> {
        const page = await this.browser.newPage();
        await page.goto(`chrome-extension://${this.extensionId}${POPUP_PATH}`, {
            waitUntil: "domcontentloaded"
        });
        await waitFor(async () => (await this.popupState(page)) !== null, {
            description: "the popup to mount"
        });
        return page;
    }

    // Opens the popup in a background tab, so the tab that was active (for example the login page
    // the user just submitted) stays the foreground tab. The popup gets the state of that tab, as
    // the real popup does when it opens over it. Call bringToFront() before driving it.
    async openPopupInBackground(): Promise<Page> {
        const url = `chrome-extension://${this.extensionId}${POPUP_PATH}`;
        const cdp = await this.browser.target().createCDPSession();
        const { targetId } = await cdp.send("Target.createTarget", { url, background: true });
        const target = await this.browser.waitForTarget(
            t => (t as unknown as { _targetId: string })._targetId === targetId,
            { timeout: 15000 }
        );
        const page = await target.page();
        if (!page) throw new Error("The background popup did not give a page");
        await cdp.detach().catch(() => undefined);
        await waitFor(async () => (await this.popupState(page)) !== null, {
            description: "the background popup to mount"
        });
        return page;
    }

    // Opens a background popup, retrying until it has the submitted data. The background stores a
    // submit asynchronously, and the popup only receives it when it connects, so the test cannot
    // know in advance when a popup opened now will have it.
    async openPopupWithSubmittedData(): Promise<Page> {
        return waitFor(
            async () => {
                const popup = await this.openPopupInBackground();
                if ((await this.popupState(popup))?.hasSubmittedData) return popup;
                await popup.close().catch(() => undefined);
                return null;
            },
            { description: "the popup to receive the submitted data" }
        );
    }

    // The first page target whose URL starts with `prefix`, for a window the extension opens itself (the
    // passkey consent window). Waits until the browser reports it. Drive it through a session on the target
    // (createCDPSession): a Page object can go stale when the window's first load replaces its frame.
    async waitForTargetUrl(prefix: string, timeout = 15000): Promise<Target> {
        return this.browser.waitForTarget(t => t.type() === "page" && t.url().startsWith(prefix), { timeout });
    }

    // The extension's service worker, or null when it is not running.
    private serviceWorkerTarget(): Target | null {
        return (
            this.browser
                ?.targets()
                .find(t => t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${this.extensionId}/`)) ?? null
        );
    }

    // Evaluates an expression in the extension's service worker, as if the user had just done
    // something (a user gesture), and returns its JSON value. See e2e/harness/menuHooks.ts.
    async serviceWorkerEval<T = unknown>(expression: string, userGesture = true): Promise<T> {
        const target = await waitFor(() => this.serviceWorkerTarget(), { description: "the service worker" });
        const cdp = await target.createCDPSession();
        try {
            const reply: any = await cdp.send("Runtime.evaluate", {
                expression,
                awaitPromise: true,
                returnByValue: true,
                userGesture
            });
            if (reply.exceptionDetails) {
                throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
            }
            return reply.result.value as T;
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    // Calls Kee's real chrome.contextMenus.onClicked listener, as the browser does when the user
    // chooses a menu item. `info` is what the browser reports; `tabId` the tab of the click.
    async clickContextMenuItem(info: { menuItemId: string; editable?: boolean; frameId?: number }, tabId: number): Promise<void> {
        const listeners = await waitFor(
            async () => ((await this.serviceWorkerEval<number>("globalThis.__e2eHooks?.clicked.length ?? 0")) > 0 ? true : null),
            { description: "Kee to register its context menu listener" }
        );
        void listeners;
        await this.serviceWorkerEval(
            `(() => { for (const l of __e2eHooks.clicked) l(${JSON.stringify(info)}, { id: ${tabId} }); return true; })()`
        );
    }

    // What chrome.action.openPopup did since the service worker started ("called", "resolved",
    // "rejected: ..."), and the notifications Kee raised.
    async openPopupOutcome(): Promise<{ openPopup: string[]; notifications: string[] }> {
        return this.serviceWorkerEval("({ openPopup: __e2eHooks.openPopup, notifications: __e2eHooks.notifications })");
    }

    // The context menu items Kee has created since its last removeAll (what the menu would show).
    async contextMenuItems(): Promise<{ id: string; title: string | null; type: string }[]> {
        return this.serviceWorkerEval("__e2eHooks.menu.slice()");
    }

    // The properties of every chrome.windows.create call Kee has made (the floating popup).
    async windowsCreateCalls(): Promise<any[]> {
        return this.serviceWorkerEval("__e2eHooks.windowsCreate.slice()");
    }

    // Turns the Firefox-like window behaviour of the staged background on or off (see
    // e2e/harness/menuHooks.ts): windows.create resolves late, and the tabs of a new window report
    // url "about:blank" and no pendingUrl until then. Turn it off again (false) when the test is done.
    async setFirefoxLikeWindows(on: boolean): Promise<void> {
        await this.serviceWorkerEval(`(__e2eHooks.firefoxLikeWindows = ${on}, true)`);
    }

    // Forgets the recorded chrome.windows.create calls.
    async clearWindowsCreateCalls(): Promise<void> {
        await this.serviceWorkerEval("(__e2eHooks.windowsCreate.length = 0, true)");
    }

    // The ids of the frames of a tab, as the browser numbers them (0 is the top frame).
    async frameIdsOf(tabId: number): Promise<{ frameId: number; url: string }[]> {
        return this.serviceWorkerEval(
            `chrome.webNavigation.getAllFrames({ tabId: ${tabId} }).then(fs => (fs ?? []).map(f => ({ frameId: f.frameId, url: f.url })))`
        );
    }

    // The type ("normal", "popup", ...) of the browser window that holds a tab.
    async windowTypeOfTab(tabId: number): Promise<string> {
        return this.serviceWorkerEval(
            `chrome.tabs.get(${tabId}).then(t => chrome.windows.get(t.windowId)).then(w => w.type)`
        );
    }

    // The windows of type "popup" that show Kee's popup page (the floating popup).
    async floatingPopupWindows(): Promise<{ id: number; type: string; left: number; top: number; width: number; height: number }[]> {
        return this.serviceWorkerEval(
            `chrome.windows.getAll({ populate: true, windowTypes: ["popup"] }).then(ws => ws
                .filter(w => (w.tabs ?? []).some(t => (t.url || t.pendingUrl || "").endsWith(${JSON.stringify(POPUP_PATH)})))
                .map(w => ({ id: w.id, type: w.type, left: w.left, top: w.top, width: w.width, height: w.height })))`
        );
    }

    // Clicks the button of an opener page (see LoginSite's /opener) that opens the sign-in page in a
    // popup window with window.open(), with a real (trusted) click, and returns the page of the
    // new window. Chromium gives that window the type "popup", with no toolbar.
    async openSigninWindow(opener: Page, pathSuffix = "/login"): Promise<Page> {
        const created = this.browser.waitForTarget(t => t.type() === "page" && t.url().endsWith(pathSuffix), {
            timeout: 15000
        });
        await opener.click("#open-signin");
        const page = await (await created).page();
        if (!page) throw new Error("The sign-in window did not give a page");
        return page;
    }

    // The id that Chromium gave the tab showing this page.
    async tabIdOf(page: Page): Promise<number> {
        const url = page.url();
        return this.serviceWorkerEval<number>(
            `chrome.tabs.query({}).then(tabs => tabs.find(t => t.url === ${JSON.stringify(url)})?.id ?? -1)`
        );
    }

    // The browser window the page is in, as Chromium reports it (bounds in device-independent pixels).
    async windowBoundsOf(page: Page): Promise<{ left: number; top: number; width: number; height: number }> {
        const cdp = await page.createCDPSession();
        try {
            const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };
            const { bounds } = (await cdp.send("Browser.getWindowBounds", { windowId })) as {
                bounds: { left: number; top: number; width: number; height: number };
            };
            return bounds;
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    // Moves and resizes the browser window of a page (bounds in device-independent pixels).
    async setWindowBounds(page: Page, bounds: { left: number; top: number; width: number; height: number }): Promise<void> {
        const cdp = await page.createCDPSession();
        try {
            const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };
            await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal", ...bounds } });
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    // Runs an expression in the popup that chrome.action.openPopup() opened (its target is not
    // exposed as a Puppeteer Page), after waiting for it to exist.
    async evalInActionPopup<T = unknown>(expression: string): Promise<T> {
        const target = await waitFor(
            () => this.browser.targets().find(t => t.url() === `chrome-extension://${this.extensionId}${POPUP_PATH}`),
            { description: "the action popup to open" }
        );
        const cdp = await target.createCDPSession();
        try {
            const reply: any = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (reply.exceptionDetails) {
                throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
            }
            return reply.result.value as T;
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    // Every open tab of the browser.
    pages(): Promise<Page[]> {
        return this.browser ? this.browser.pages() : Promise.resolve([]);
    }

    // Every open browser target (pages, workers, popups).
    targets(): Target[] {
        return this.browser?.targets() ?? [];
    }

    // A real (trusted) left click at a point in the popup that chrome.action.openPopup() opened. Puppeteer
    // does not expose that popup as a page, so the mouse events go through the popup target's DevTools
    // session. The point is in the popup's viewport coordinates.
    async clickInActionPopup(point: { x: number; y: number }): Promise<void> {
        const target = await waitFor(
            () => this.browser.targets().find(t => t.url() === `chrome-extension://${this.extensionId}${POPUP_PATH}`),
            { description: "the action popup to open" }
        );
        const cdp = await target.createCDPSession();
        try {
            const at = { x: point.x, y: point.y, button: "left" as const, clickCount: 1 };
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
        } finally {
            await cdp.detach().catch(() => undefined);
        }
    }

    // The URLs of every open browser target (pages, workers, popups).
    browserTargetUrls(): string[] {
        return this.browser.targets().map(t => t.url());
    }

    // Closes the popup that openPopup() opened, if there is one.
    async closeActionPopups(): Promise<void> {
        for (const t of this.browser.targets()) {
            if (t.url() === `chrome-extension://${this.extensionId}${POPUP_PATH}`) {
                const cdp = await t.createCDPSession().catch(() => null);
                await cdp?.send("Page.close").catch(() => undefined);
            }
        }
    }

    // Reads the popup's Pinia state (the `kee` store). Returns null until the popup has mounted.
    async popupState(page: Page): Promise<PopupState | null> {
        return page.evaluate(() => {
            const container = document.querySelector("#main") as any;
            const pinia = container?.__vue_app__?.config.globalProperties.$pinia;
            const state = pinia?.state.value?.kee;
            if (!state) return null;
            return JSON.parse(
                JSON.stringify({
                    KeePassDatabases: state.KeePassDatabases ?? [],
                    searchResults: state.searchResults ?? null,
                    currentSearchTerm: state.currentSearchTerm ?? null,
                    connected: !!state.connected,
                    hasSubmittedData: (state.saveState?.submittedData?.fields?.length ?? 0) > 0
                })
            );
        });
    }

    // Types a search term into an open popup and waits for the results to reach the store.
    // `until` decides when the results are the ones for this term (the store can briefly hold the
    // previous term's results). By default it waits for a result whose title contains the term.
    async search(
        popup: Page,
        term: string,
        until: (state: PopupState) => boolean = state =>
            (state.searchResults ?? []).some(r => String(r.title).toLowerCase().includes(term.toLowerCase()))
    ): Promise<PopupState> {
        // Replace whatever is in the box, so that successive searches in one popup are independent.
        // The popup animates its app bar in when it opens, so the box can be briefly unclickable.
        await waitFor(
            () => popup.click("#searchBox").then(() => true),
            { description: "the search box to be clickable" }
        );
        await popup.keyboard.down("Control");
        await popup.keyboard.press("KeyA");
        await popup.keyboard.up("Control");
        await popup.keyboard.press("Backspace");
        await popup.keyboard.type(term);
        return waitFor(
            async () => {
                const state = await this.popupState(popup);
                return state && state.currentSearchTerm === term && until(state) ? state : null;
            },
            { description: `search results for "${term}"` }
        );
    }

    // Sends a KPRPCListener signal (for example 4, "database opened") to the vault page, which
    // makes the extension refresh its databases. The vault page must be connected first.
    async signal(code: number): Promise<void> {
        if (!this.vaultPage || this.vaultPage.isClosed()) {
            throw new Error("No vault page is open. Call connectVault() first.");
        }
        await waitFor(() => this.mock.sseClientCount > 0, {
            description: "the vault page to subscribe to signals"
        });
        await this.vaultPage.bringToFront();
        this.mock.signal(code);
    }

    // Sets the expired-entries mode through the settings page, as a user does, and waits until the
    // stored configuration has it. The background and the popups reload their configuration from
    // storage when it changes. Call it before the page or popup whose behaviour it changes is opened.
    async setExpiredEntriesMode(mode: "remind" | "hide"): Promise<void> {
        const page = await this.browser.newPage();
        try {
            await page.goto(`chrome-extension://${this.extensionId}${SETTINGS_PATH}`, {
                waitUntil: "domcontentloaded"
            });
            await page.waitForSelector("#pref_expiredEntriesMode_desc", { timeout: 15000 });
            await page.select("#pref_expiredEntriesMode_desc", mode);
            await waitFor(async () => (await storedConfigValue(page, "expiredEntriesMode")) === mode, {
                description: `the stored expired-entries mode to be "${mode}"`
            });
        } finally {
            await page.close().catch(() => undefined);
        }
    }

    // Sets "Always open Kee's popup in its own window" through the settings page, as a user does, and
    // waits until the stored configuration has it. Restore it (false) when the test is done.
    async setAlwaysOpenFloatingPopup(on: boolean): Promise<void> {
        const page = await this.browser.newPage();
        try {
            await page.goto(`chrome-extension://${this.extensionId}${SETTINGS_PATH}`, {
                waitUntil: "domcontentloaded"
            });
            await page.waitForSelector("#pref_alwaysOpenFloatingPopup_label", { timeout: 15000 });
            const checked = await page.$eval("#pref_alwaysOpenFloatingPopup_label", el => (el as HTMLInputElement).checked);
            if (checked !== on) await page.click("#pref_alwaysOpenFloatingPopup_label");
            await waitFor(async () => (await storedConfigValue(page, "alwaysOpenFloatingPopup")) === on, {
                description: `the stored alwaysOpenFloatingPopup to be ${on}`
            });
        } finally {
            await page.close().catch(() => undefined);
        }
    }

    // Turns "When Kee chooses a form" on the settings page to Fill and submit (on) or Fill (off), as a
    // user does, and waits until autoSubmitForms is in storage. Call it before the pages whose
    // behaviour it changes are opened.
    async setAutoSubmitForms(on: boolean): Promise<void> {
        const page = await this.browser.newPage();
        try {
            await page.goto(`chrome-extension://${this.extensionId}${SETTINGS_PATH}`, {
                waitUntil: "domcontentloaded"
            });
            await page.waitForSelector("#pref_when_kee_chooses_standard_form_desc", { timeout: 15000 });
            await page.select("#pref_when_kee_chooses_standard_form_desc", on ? "FillAndSubmit" : "Fill");
            await waitFor(async () => (await storedConfigValue(page, "autoSubmitForms")) === on, {
                description: `the stored auto-submit setting to be ${on}`
            });
        } finally {
            await page.close().catch(() => undefined);
        }
    }

    // Turns "When one matching network login" on the settings page on or off, as a user does, and waits
    // until the stored configuration has it. Call it before the page whose behaviour it changes is opened.
    async setNetworkAuthAutoSubmit(on: boolean): Promise<void> {
        const selector = "#pref_when_one_matching_network_login";
        const page = await this.browser.newPage();
        try {
            await page.goto(`chrome-extension://${this.extensionId}${SETTINGS_PATH}`, {
                waitUntil: "domcontentloaded"
            });
            await page.waitForSelector(selector, { timeout: 15000 });
            const checked = () => page.$eval(selector, el => (el as HTMLInputElement).checked);
            // The page ticks the box once its configuration has loaded, so wait for that before deciding.
            const stored = async () => (await storedConfigValue(page, "autoSubmitNetworkAuthWithSingleMatch")) === true;
            await waitFor(async () => (await checked()) === (await stored()), {
                description: "the settings page to show the stored network login setting"
            });
            if ((await checked()) !== on) await page.$eval(selector, el => (el as HTMLInputElement).click());
            await waitFor(async () => (await storedConfigValue(page, "autoSubmitNetworkAuthWithSingleMatch")) === on, {
                description: `the stored network login setting to be ${on}`
            });
        } finally {
            await page.close().catch(() => undefined);
        }
    }

    // The network auth chooser windows that are open now, as pages (only those whose page exists).
    async networkAuthWindows(): Promise<Page[]> {
        const pages: Page[] = [];
        for (const target of this.browser?.targets() ?? []) {
            if (!isNetworkAuthUrl(target.url())) continue;
            const page = await target.page().catch(() => null);
            if (page && !page.isClosed()) pages.push(page);
        }
        return pages;
    }

    // The pages (tabs and windows) whose URL starts with `prefix`, open now.
    async pagesWithUrlPrefix(prefix: string): Promise<Page[]> {
        const pages: Page[] = [];
        for (const target of this.browser?.targets() ?? []) {
            if (target.type() !== "page" || !target.url().startsWith(prefix)) continue;
            const page = await target.page().catch(() => null);
            if (page && !page.isClosed()) pages.push(page);
        }
        return pages;
    }

    // How many network auth chooser windows are open now.
    networkAuthWindowCount(): number {
        return (this.browser?.targets() ?? []).filter(t => isNetworkAuthUrl(t.url())).length;
    }

    // How many network auth chooser windows have appeared since the browser started, open or closed.
    networkAuthWindowsSeen(): number {
        return this.networkAuthTargetsSeen.size;
    }

    // Waits for a network auth chooser window whose Vue app has rendered, and returns its page.
    async waitForNetworkAuthWindow(): Promise<Page> {
        return waitFor(
            async () => {
                for (const page of await this.networkAuthWindows()) {
                    if (await page.$("h1")) return page;
                }
                return null;
            },
            { timeout: 15000, description: "a network login window with its form rendered" }
        );
    }

    // Closes every tab except the vault page. Call after each test.
    async closeTestPages(): Promise<void> {
        for (const page of await this.browser.pages()) {
            if (page === this.vaultPage) continue;
            await page.close().catch(() => undefined);
        }
    }

    // Closes test tabs and throws if the extension or the mock reported anything unexpected.
    // Use it in afterEach so that every test is checked.
    async endTest(): Promise<void> {
        await this.closeTestPages();
        const problems: string[] = [];
        if (this.errors.length) problems.push(`Uncaught exceptions:\n  ${this.errors.join("\n  ")}`);
        if (this.mock.unexpected.length) {
            problems.push(
                `Unexpected JSON-RPC calls:\n  ${this.mock.unexpected
                    .map(u => `${u.method}: ${u.reason}`)
                    .join("\n  ")}`
            );
        }
        if (this.mock.protocolEvents.length) {
            problems.push(
                `Protocol errors reported by the page:\n  ${this.mock.protocolEvents
                    .map(e => JSON.stringify(e.body))
                    .join("\n  ")}`
            );
        }
        this.errors.length = 0;
        if (problems.length === 0) return;
        const context = this.consoleErrors.slice(-20);
        this.consoleErrors.length = 0;
        throw new Error(
            [
                ...problems,
                context.length ? `Recent console errors (not failing by themselves):\n  ${context.join("\n  ")}` : ""
            ]
                .filter(Boolean)
                .join("\n")
        );
    }

    async close(): Promise<void> {
        const browser = this.browser;
        this.browser = null;
        if (browser) {
            await withTimeout(browser.close(), 15000).catch(() => undefined);
        }
        await this.login.stop().catch(() => undefined);
        await this.mock.stop().catch(() => undefined);
        if (this.profileDir) rmSync(this.profileDir, { recursive: true, force: true });
    }
}

function loadTls(): TlsMaterial {
    return {
        key: readFileSync(join(CERT_DIR, "key.pem"), "utf8"),
        cert: readFileSync(join(CERT_DIR, "cert.pem"), "utf8")
    };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
        promise.then(
            v => {
                clearTimeout(timer);
                resolve(v);
            },
            e => {
                clearTimeout(timer);
                reject(e);
            }
        );
    });
}
