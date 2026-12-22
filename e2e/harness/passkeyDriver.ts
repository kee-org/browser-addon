import { randomBytes } from "crypto";
import type { CDPSession, Page } from "puppeteer-core";
import type { PasskeySite } from "../mock/passkeySite";
import type { E2ESession } from "./session";
import { waitFor } from "./waitFor";

// Helpers for the passkey scenarios: the passkey setting, running the site's functions as a user
// gesture, and the consent window (src/dialogs/passkeyConsent.html), which the background opens for
// every passkey request that Kee handles (PASSKEYS_PLAN 11, 9.3).

export const CONSENT_PAGE_PATH = "/dist/dialogs/passkeyConsent.html";

// The background accepts an approval only 750 ms (ARMING_MS in approvalGates.ts) after it was told the
// window is armed, and the dialog reports "armed" at 750 ms after it became visible and focused. This
// wait is taken after the button turns on, so the approval arrives after the background's own check.
const ARMED_CLICK_DELAY_MS = 800;

// Labels of the buttons in the consent window (passkey_consent_* in _locales/en/messages.json).
export const LABELS = {
    cancel: "Cancel",
    useBrowser: "Use browser or another device",
    save: "Save passkey",
    signIn: "Sign in",
    ok: "OK",
    close: "Close",
    tryBrowser: "Try the browser instead",
    errorText: "Kee could not complete this request.",
    // Option B: the extension's own signature check failed (PASSKEY_SIGNATURE_INVALID).
    signatureErrorText: "Kee checked the passkey's reply and it was not valid"
};
// The "Save to" choices of a create (passkey_consent_* in _locales/en/messages.json).
export const SAVE_TO = {
    newEntry: "New entry",
    existingEntry: "Add to an existing entry",
    database: "Database",
    group: "Group"
};
// The approve button: Save passkey (create), Sign in (get), or OK when the passkey already exists (excluded).
const PRIMARY_LABELS = [LABELS.save, LABELS.signIn, LABELS.ok];

// Evaluated in the consent window: the native select whose <label> has this text.
const SELECT_BY_LABEL = `const selectByLabel = text => {
    const label = Array.from(document.querySelectorAll("label")).find(l => l.textContent.trim() === text);
    return label && label.htmlFor ? document.getElementById(label.htmlFor) : null;
};`;

// Evaluated in the consent window before a press: the centre of an element, as a point in the viewport.
const CENTRE_HELPER = "const centreOf = el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };";

// The consent windows that are open now, by URL (the browser's own list of targets).
export function consentWindowCount(session: E2ESession): number {
    const prefix = `chrome-extension://${session.extensionId}${CONSENT_PAGE_PATH}`;
    return session.browserTargetUrls().filter(url => url.startsWith(prefix)).length;
}

// A virtual WebAuthn authenticator (CDP WebAuthn domain) attached to one page. It is the browser's own
// authenticator: a call that Kee falls through to reaches it. Keep the object alive for the test (the
// authenticator goes away when its CDP session does).
export class VirtualAuthenticator {
    private constructor(
        private readonly cdp: CDPSession,
        readonly id: string
    ) {}

    static async attach(page: Page): Promise<VirtualAuthenticator> {
        const cdp = await pageSession(page);
        await cdp.send("WebAuthn.enable", { enableUI: false });
        const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
            options: {
                protocol: "ctap2",
                transport: "internal",
                hasResidentKey: true,
                hasUserVerification: true,
                isUserVerified: true,
                automaticPresenceSimulation: true
            }
        });
        return new VirtualAuthenticator(cdp, authenticatorId);
    }

    async credentials(): Promise<Array<{ credentialId: string; rpId?: string; userHandle?: string }>> {
        const reply = await this.cdp.send("WebAuthn.getCredentials", { authenticatorId: this.id });
        return reply.credentials;
    }

    async count(): Promise<number> {
        return (await this.credentials()).length;
    }

    // Adds a resident credential for an RP ID with a key the test made, so a get can find it.
    async addCredential(rpId: string, credentialId: Buffer, privateKeyPkcs8: Buffer, userHandle: Buffer): Promise<void> {
        await this.cdp.send("WebAuthn.addCredential", {
            authenticatorId: this.id,
            credential: {
                credentialId: credentialId.toString("base64"),
                isResidentCredential: true,
                rpId,
                privateKey: privateKeyPkcs8.toString("base64"),
                userHandle: userHandle.toString("base64"),
                signCount: 0
            }
        });
    }
}

// Sets passkey settings in the stored configuration (one page, the format ConfigManager reads). The
// background registers or removes the passkey scripts when the setting changes.
async function setStoredFlags(session: E2ESession, flags: Record<string, boolean>): Promise<void> {
    const page = await session.openUrl(`chrome-extension://${session.extensionId}/dist/settings/index.html`);
    try {
        await page.evaluate(async (values: Record<string, boolean>) => {
            const count = (await chrome.storage.local.get("keeConfigPageCount"))["keeConfigPageCount"] as number;
            let text = "";
            for (let i = 0; i < count; i++) {
                text += (await chrome.storage.local.get("keeConfigPage" + i))["keeConfigPage" + i] ?? "";
            }
            const config = JSON.parse(text);
            Object.assign(config, values);
            await chrome.storage.local.set({ keeConfigPageCount: 1, keeConfigPage0: JSON.stringify(config) });
        }, flags);
    } finally {
        await page.close().catch(() => undefined);
    }
}

export async function setPasskeysEnabled(session: E2ESession, enabled: boolean): Promise<void> {
    await setStoredFlags(session, { passkeysEnabled: enabled });
}

// The automatic upgrade setting (F4), off unless a test turns it on.
export async function setPasskeysAutoUpgrade(session: E2ESession, enabled: boolean): Promise<void> {
    await setStoredFlags(session, { passkeysAutoUpgrade: enabled });
}

// One DevTools session per page, shared by the gesture calls and the virtual authenticator. It is never
// detached: detaching another session of the page disables the authenticator (WebAuthn.getCredentials then
// fails with "not been enabled for this session"), so the sessions are kept, as the existing fall-through
// suite keeps its own.
const pageSessions = new WeakMap<Page, Promise<CDPSession>>();
export function pageSession(page: Page): Promise<CDPSession> {
    let session = pageSessions.get(page);
    if (!session) {
        session = page.createCDPSession();
        pageSessions.set(page, session);
    }
    return session;
}

// Runs an expression in the page's main world as if from a user gesture, and returns its value. A
// passkey request needs the gesture, as a real click would give it.
export async function runWithGesture<T = any>(page: Page, expression: string): Promise<T> {
    const cdp = await pageSession(page);
    const result: any = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
    });
    if (result.exceptionDetails) throw new Error(`page expression failed: ${result.exceptionDetails.text}`);
    return result.result.value as T;
}

// True once Kee's MAIN-world wrapper replaced navigator.credentials.create on the page.
export async function wrapperInstalled(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const d = Object.getOwnPropertyDescriptor(CredentialsContainer.prototype, "create");
        return !!d && !/\[native code\]/.test(Function.prototype.toString.call(d.value));
    });
}

// Outcome of a site call (window.runCreate / window.runGet, see passkeySite.ts).
export interface SiteResult {
    resolved: boolean;
    ok: boolean;
    name: string | null;
    message?: string;
    reasons: string[];
    id?: string;
    rawId?: string | null;
    type?: string;
    ownKeys?: number;
    hasToJSON?: boolean;
    instanceOfPublicKeyCredential?: boolean;
    clientExtensionResults?: unknown;
}

// The consent window for one passkey request. It is driven the way a user drives it: by the text on its
// buttons, with real (trusted) mouse events from the browser. The session is on the window's target, so it
// keeps working when the window's frame is replaced during its first load.
export class ConsentWindow {
    private constructor(private readonly cdp: CDPSession) {}

    // Waits for the consent window of the request in progress, brings it to the front and returns it.
    static async next(session: E2ESession): Promise<ConsentWindow> {
        const prefix = `chrome-extension://${session.extensionId}${CONSENT_PAGE_PATH}`;
        // A consent page that the previous request has just closed (a popup going away) can still be listed for a
        // moment. Attaching to it fails, so keep looking until a live one answers.
        const deadline = Date.now() + 15000;
        for (;;) {
            const target = await session.waitForTargetUrl(prefix);
            try {
                const cdp = await target.createCDPSession();
                await cdp.send("Page.bringToFront").catch(() => undefined);
                return new ConsentWindow(cdp);
            } catch (err) {
                if (Date.now() > deadline) throw err;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
    }

    // Evaluates an expression in the window and returns its value.
    private async evaluate<T>(expression: string): Promise<T> {
        const reply: any = await this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
        return reply.result.value as T;
    }

    // Whether the window has gone (closed by the user, by Kee, or after a decision).
    async isClosed(): Promise<boolean> {
        try {
            await this.evaluate("1");
            return false;
        } catch {
            return true;
        }
    }

    // The visible text of the window.
    async text(): Promise<string> {
        return this.evaluate<string>("document.body ? document.body.innerText : ''");
    }

    // Whether this page is the toolbar popup rather than a window. A popup belongs to no browser window, so
    // the browser has no window for its target (the fallback window does).
    async isToolbarPopup(): Promise<boolean> {
        try {
            await this.cdp.send("Browser.getWindowForTarget");
            return false;
        } catch {
            return true;
        }
    }

    // Waits until the window shows this text (it may still be loading when it first appears).
    async waitForText(fragment: string): Promise<void> {
        await waitFor(async () => (await this.text()).includes(fragment), {
            description: `the consent window to show "${fragment}"`
        });
    }

    // Waits until the window shows its error state (the server or the stored result failed). "signature"
    // waits for the specific message of a reply whose signature did not verify (Option B); "any" accepts
    // either message.
    async waitForError(kind: "any" | "generic" | "signature" = "any"): Promise<void> {
        const wanted = kind === "generic" ? [LABELS.errorText] : kind === "signature" ? [LABELS.signatureErrorText] : [LABELS.errorText, LABELS.signatureErrorText];
        await waitFor(async () => {
            const text = await this.text();
            return wanted.some(fragment => text.includes(fragment));
        }, { description: `the consent window to show its ${kind === "any" ? "" : kind + " "}error state` });
    }

    // Waits until the approve button is on, then waits out the background's arming delay.
    async waitArmed(): Promise<void> {
        await waitFor(() => this.primaryEnabled(), { description: "the approve button in the consent window to turn on" });
        await new Promise(resolve => setTimeout(resolve, ARMED_CLICK_DELAY_MS));
    }

    // Approves (Save passkey or Sign in) once the window is armed.
    async approve(): Promise<void> {
        await this.waitArmed();
        await this.clickButton(PRIMARY_LABELS, true);
    }

    // Clicks the approve button straight away, before the window is armed. The button is off then, so
    // nothing may happen; a later approve() must still be needed.
    async clickTooEarly(): Promise<void> {
        await this.clickButton(PRIMARY_LABELS, false);
    }

    // Each of these returns once the page has gone, so the next request never starts beside a page that is
    // still closing (a popup that is being torn down can still be listed and attachable for a moment).
    async cancel(): Promise<void> {
        await this.clickButton([LABELS.cancel], true);
        await this.waitGone();
    }

    // The button that hands the request back to the browser's own UI.
    async useBrowser(): Promise<void> {
        await this.clickButton([LABELS.useBrowser, LABELS.tryBrowser], true);
        await this.waitGone();
    }

    // The error state's Close button (the request is refused).
    async close(): Promise<void> {
        await this.clickButton([LABELS.close], true);
        await this.waitGone();
    }

    private async waitGone(): Promise<void> {
        await waitFor(() => this.isClosed(), { timeout: 5000, description: "the consent page to close" });
    }

    // The window's own close button (the title bar X): the page closes the window, as the browser does.
    async closeWindow(): Promise<void> {
        await this.cdp.send("Page.close").catch(() => undefined);
    }

    // Whether the approve button is on right now.
    async primaryEnabled(): Promise<boolean> {
        return this.evaluate<boolean>(`(() => {
            const labels = ${JSON.stringify(PRIMARY_LABELS)};
            return Array.from(document.querySelectorAll("button")).some(
                b => labels.includes((b.textContent ?? "").trim()) && b.offsetParent !== null && !b.disabled);
        })()`);
    }

    // Clicks a visible button with one of these labels: a trusted press at its centre. With `enabledOnly`,
    // waits until the button is on.
    private async clickButton(labels: string[], enabledOnly: boolean): Promise<void> {
        await this.pressWhen(
            `(() => {
                const wanted = ${JSON.stringify(labels)};
                const button = Array.from(document.querySelectorAll("button")).find(
                    b => wanted.includes((b.textContent ?? "").trim()) && b.offsetParent !== null && (!${enabledOnly} || !b.disabled));
                return button ? centreOf(button) : null;
            })()`,
            `a consent window button (${labels.join(" / ")})`
        );
    }

    // Presses (trusted mouse events at the point) once the expression gives a point, waiting for it.
    private async pressWhen(pointExpression: string, description: string): Promise<void> {
        await waitFor(
            async () => {
                const point = await this.evaluate<{ x: number; y: number } | null>(`(() => {
                    ${CENTRE_HELPER}
                    return ${pointExpression};
                })()`);
                if (!point) return false;
                const at = { x: point.x, y: point.y, button: "left" as const, clickCount: 1 };
                await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
                await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
                // The release can close the page before the browser answers, so a page that has gone was pressed.
                await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }).catch(e => {
                    if (!this.isClosed() && !/Session closed|Target closed/.test(String(e))) throw e;
                });
                return true;
            },
            { description }
        );
    }

    // Chooses the "Save to" radio with this label (SAVE_TO), as a user clicks it.
    async chooseRadio(label: string): Promise<void> {
        await this.pressWhen(
            `(() => {
                const radio = Array.from(document.querySelectorAll(".v-selection-control")).find(
                    el => el.offsetParent !== null && (el.textContent ?? "").trim() === ${JSON.stringify(label)});
                return radio ? centreOf(radio) : null;
            })()`,
            `the "${label}" radio in the consent window`
        );
    }

    // Picks an option of the native select with this label the way a keyboard user does: the select takes
    // focus, and the arrow keys move its value until it shows the option.
    async chooseOption(selectLabel: string, option: string): Promise<void> {
        const focused = await this.evaluate<boolean>(`(() => {
            ${SELECT_BY_LABEL}
            const select = selectByLabel(${JSON.stringify(selectLabel)});
            if (!select) return false;
            select.focus();
            return true;
        })()`);
        if (!focused) throw new Error(`no select labelled "${selectLabel}" in the consent window`);
        for (let presses = 0; presses < 20; presses++) {
            const step = await this.evaluate<{ shown: string; from: number; to: number }>(`(() => {
                ${SELECT_BY_LABEL}
                const select = selectByLabel(${JSON.stringify(selectLabel)});
                const to = Array.from(select.options).findIndex(o => o.text.trim() === ${JSON.stringify(option)});
                return { shown: select.options[select.selectedIndex]?.text.trim() ?? "", from: select.selectedIndex, to };
            })()`);
            if (step.to < 0) throw new Error(`no option "${option}" in the "${selectLabel}" select`);
            if (step.shown === option) return;
            const key = step.to > step.from ? "ArrowDown" : "ArrowUp";
            const code = key === "ArrowDown" ? 40 : 38;
            await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
            await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error(`could not choose "${option}" in the "${selectLabel}" select`);
    }

    // The text of the option the native select with this label shows.
    async selectedOption(selectLabel: string): Promise<string> {
        return this.evaluate<string>(`(() => {
            ${SELECT_BY_LABEL}
            const select = selectByLabel(${JSON.stringify(selectLabel)});
            return select ? (select.options[select.selectedIndex]?.text.trim() ?? "") : "";
        })()`);
    }
}

// Runs a site call and returns its outcome. The site's window.runCreate or window.runGet resolves
// only when the request is done (approved, refused or fallen through), so the caller awaits the
// returned promise after it has driven the consent window.
export function siteCall(page: Page, fn: "runCreate" | "runGet", spec: unknown): Promise<SiteResult> {
    const call = runWithGesture<SiteResult>(page, `window.${fn}(${JSON.stringify(spec)})`);
    // A test that fails before awaiting the call must not leave an unhandled rejection behind (the page is
    // closed at the end of the test). Awaiting the call still rejects as usual.
    call.catch(() => undefined);
    return call;
}

// ---- shared helpers for the passkey test files (the scenarios of PASSKEYS_PLAN 16.3) ----------------

export const RP_ID = "localhost";
export const PASSKEY_RPCS = ["FindPasskeys", "CreatePasskey", "GetPasskeyAssertion"];
export const PASSKEY_ENTRY_TITLE = "Passkey test site (Passkey)";
export const PASSKEY_USER_NAME = "alice@example.test";

export function base64url(bytes: Buffer): string {
    return bytes.toString("base64url");
}

// Options for navigator.credentials.create, as the site's runCreate takes them. The RP ID is the page's own
// host name for a call the browser must handle itself (Chromium refuses "localhost" from tN.localhost), and
// "localhost" for a call Kee handles (Kee accepts both).
export function createSpec(rpId = RP_ID, challenge = base64url(randomBytes(32))) {
    return {
        rp: { id: rpId, name: "Passkey test site" },
        user: { id: base64url(randomBytes(16)), name: PASSKEY_USER_NAME, displayName: "Alice" },
        challenge
    };
}

// Options for navigator.credentials.get, as the site's runGet takes them.
export function getSpec(rawId: string, rpId = RP_ID, challenge = base64url(randomBytes(32))) {
    return { rpId, challenge, allowCredentials: [rawId] };
}

// Opens the test site on a host name (for example t3.localhost) and waits until Kee's wrapper is on the
// page. Each test uses its own host name, so the per-origin limits of the extension start fresh.
export async function openSiteOn(session: E2ESession, site: PasskeySite, host: string): Promise<Page> {
    const page = await session.openUrl(`${site.origin(host)}/`);
    await waitFor(() => wrapperInstalled(page), { description: "Kee's passkey wrapper on the test site" });
    return page;
}

// Opens the test site with the setting off: no wrapper, the browser's own functions.
export async function openPlainSiteOn(session: E2ESession, site: PasskeySite, host: string): Promise<Page> {
    const page = await session.openUrl(`${site.origin(host)}/`);
    if (await wrapperInstalled(page)) throw new Error("the wrapper is on the page with the setting off");
    return page;
}

// Registers a passkey through the consent window and returns its raw id (base64url).
export async function createPasskeyVia(session: E2ESession, page: Page, rpId = RP_ID): Promise<string> {
    const pending = siteCall(page, "runCreate", createSpec(rpId));
    const consent = await ConsentWindow.next(session);
    await consent.approve();
    const created = await pending;
    if (!(created.resolved && created.ok)) throw new Error(`the setup passkey was not created: ${JSON.stringify(created)}`);
    await waitFor(async () => consentWindowCount(session) === 0, { description: "the setup consent window to close" });
    return created.rawId as string;
}

// Calls one of the three static signal methods on the test site (F6). The result says whether the browser's own
// promise resolved with undefined, or which error it rejected or threw with (the page sees the native result).
export interface SignalResult {
    resolved: boolean;
    isUndefined?: boolean;
    name?: string;
}

export function siteSignal(page: Page, method: "signalUnknownCredential" | "signalAllAcceptedCredentials" | "signalCurrentUserDetails", options: unknown): Promise<SignalResult> {
    return runWithGesture<SignalResult>(page, `window.signal(${JSON.stringify(method)}, ${JSON.stringify(options)})`);
}

// Which of the three signal methods the browser provides on the test site, in the order of the method names.
export function siteSignalSupport(page: Page): Promise<boolean[]> {
    return page.evaluate(() => (window as any).signalSupport());
}

// The browser's capability record as the test site's page sees it (F8). `record` is present when the method exists
// and resolves; `rejected` holds the error name when it rejects.
export interface CapabilityAnswer {
    supported: boolean;
    record?: Record<string, unknown>;
    rejected?: string;
}
export function siteCapabilityRecord(page: Page): Promise<CapabilityAnswer> {
    return page.evaluate(() => (window as any).capabilityRecord());
}

// The passkey RPCs the extension sent since the mock had `start` calls (see KeeVaultMock.methodsCalled).
export function passkeyRpcsSince(session: E2ESession, start: number): string[] {
    return session.mock.methodsCalled().slice(start).filter(m => PASSKEY_RPCS.includes(m));
}

// Passkey entries in the mock vault.
export function storedPasskeysIn(session: E2ESession) {
    return session.mock.databases.flatMap(db => db.entries.filter(e => e.passkey));
}
