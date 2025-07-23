import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { startTestSite, TestSiteHandle } from "../harness/testSite";
import { fieldValue, typeInto } from "../harness/saveFlow";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { MockDatabase, defaultLoginFields } from "../mock/vaultModel";

// The regression test site (testsite/, see testsite/README.md) on a free 127.0.0.1 port. Kee is
// driven through the Kee Vault event session with DTO v2.
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The entry for alice on the test site. The entry matches every page on this origin, so a test
// that must not autofill uses unrelatedVault() instead.
function siteVault(origin: string, username: string, password: string, title = "Test site login"): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: "dGVzdHNpdGUtZW50cnktMDAx",
                    title,
                    urls: [`${origin}/`],
                    behaviour: "Default",
                    fields: defaultLoginFields(username, password),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// A database with an entry for another host only, so that no test site page matches.
function unrelatedVault(): MockDatabase[] {
    const vault = siteVault("https://unrelated.example.org", "nobody", "nobody-pass");
    vault[0].entries[0].urls = ["https://unrelated.example.org/"];
    return vault;
}

interface SubmittedField {
    name: string;
    value: string;
    type: string;
}

interface SubmittedData {
    url: string;
    fields: SubmittedField[];
    isPasswordChangeForm: boolean;
    isRegistrationForm: boolean;
    updateTarget: unknown;
}

// The submitted data the popup holds for the foreground tab (saveState.submittedData in its store).
async function submittedData(popup: Page): Promise<SubmittedData | null> {
    return popup.evaluate(() => {
        const container = document.querySelector("#main") as any;
        const pinia = container?.__vue_app__?.config.globalProperties.$pinia;
        const data = pinia?.state.value?.kee?.saveState?.submittedData;
        if (!data) return null;
        return JSON.parse(
            JSON.stringify({
                url: data.url,
                fields: (data.fields ?? []).map((f: any) => ({ name: f.name, value: f.value, type: f.type })),
                isPasswordChangeForm: !!data.isPasswordChangeForm,
                isRegistrationForm: !!data.isRegistrationForm,
                updateTarget: data.updateTarget ?? null
            })
        );
    });
}

// Opens one background popup and waits until its store holds submitted data that contains
// `password`. The popup offers the first stored submit as soon as there is one, so a plain
// openPopupWithSubmittedData() can return the earlier attempt. The popup is kept open while it
// waits, because closing a popup changes the foreground tab that the background reads from.
async function popupWithSubmittedPassword(session: E2ESession, password: string): Promise<Page> {
    const popup = await session.openPopupInBackground();
    await waitFor(
        async () => ((await submittedData(popup))?.fields ?? []).some(f => f.value === password),
        { description: `the popup to hold the submitted password "${password}"` }
    );
    return popup;
}

// Reads a field inside nested open shadow roots. `hosts` are the custom element selectors from the
// document down to the root that holds the field, and `selector` picks the field inside it.
async function shadowValue(page: Page, hosts: string[], selector: string): Promise<string | null> {
    return page.evaluate(
        (path: string[], sel: string) => {
            let root: any = document;
            for (const host of path) {
                root = root.querySelector(host)?.shadowRoot;
                if (!root) return null;
            }
            const el = root.querySelector(sel) as HTMLInputElement | null;
            return el ? el.value : null;
        },
        hosts,
        selector
    );
}

// Whether the stored config has autoSubmitForms on. The config is kept in storage pages (see
// ConfigManager.save). Returns null when no config has been stored yet.
async function storedAutoSubmit(page: Page): Promise<boolean | null> {
    return page.evaluate(async () => {
        const stored: any = await chrome.storage.local.get();
        const count = stored.keeConfigPageCount;
        if (!count) return null;
        let text = "";
        for (let i = 0; i < count; i++) text += stored["keeConfigPage" + i] ?? "";
        return JSON.parse(text).autoSubmitForms === true;
    });
}

// Sets "When Kee chooses a form" on the settings page to Fill and submit (on) or Fill (off), the way
// a user does, and waits until the setting is in storage, where the background reads it from.
async function setAutoSubmitSetting(session: E2ESession, on: boolean): Promise<void> {
    const page = await session.openUrl(`chrome-extension://${session.extensionId}/dist/settings/index.html`);
    try {
        await page.select("#pref_when_kee_chooses_standard_form_desc", on ? "FillAndSubmit" : "Fill");
        await waitFor(async () => (await storedAutoSubmit(page)) === on, {
            description: `the auto-submit setting to be ${on} in storage`
        });
    } finally {
        await page.close();
    }
}

describe.skipIf(!browserAvailable())("test site (testsite/), DTO v2", () => {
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

    // The accounts live in the browser's localStorage, which every test in this file shares. Put the
    // seeded accounts back before each test, so that a password changed by one test is not the
    // starting point of the next.
    beforeEach(async () => {
        const page = await session.openUrl(`${site.origin}/index.html`);
        await page.evaluate(() => (window as any).TestSite.reset());
        await page.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    // ---------- read path: autofill and fill rules ----------

    it("login.html: autofills the username and password from the v2 entry", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/login.html`);

        await waitFor(async () => (await fieldValue(page, "#password")) === "alice-pass-1", {
            description: "the password to be autofilled on login.html"
        });
        expect(await fieldValue(page, "#username")).toBe("alice");
    });

    it("hidden-login.html: does not autofill a form inside a collapsed dropdown before a click reveals it", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/hidden-login.html`);

        // Give the content script time to scan. The hidden form must stay empty.
        await quietWindow(2500);
        expect(await fieldValue(page, "#password")).toBe("");
        expect(await fieldValue(page, "#username")).toBe("");
    });

    // The fill is held back until a click or focus reveals the form. page.ts then rescans, because
    // Kee's MutationObserver does not see a hidden attribute being removed.
    it("hidden-login.html: fills the form after a click reveals it", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/hidden-login.html`);
        await quietWindow(1500);

        await page.click("#reveal-login");
        await waitFor(async () => (await fieldValue(page, "#password")) === "alice-pass-1", {
            description: "the revealed form to be autofilled",
            timeout: 8000
        });
    });

    it("hidden-login.html?variant=clipped: never autofills a form clipped to nothing", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/hidden-login.html?variant=clipped`);

        await quietWindow(3000);
        expect(await fieldValue(page, "#password")).toBe("");
        expect(await fieldValue(page, "#username")).toBe("");
    });

    it("big-dom.html: fills the login form after about 9,000 generated elements", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const started = Date.now();
        const page = await session.openUrl(`${site.origin}/big-dom.html`);

        await waitFor(async () => (await fieldValue(page, "#password")) === "alice-pass-1", {
            description: "the password to be autofilled on big-dom.html",
            timeout: 10000
        });
        expect(Date.now() - started).toBeLessThan(10000);
        expect(await fieldValue(page, "#username")).toBe("alice");
    });

    // ---------- known gaps: recorded with it.fails until the product handles them ----------

    // The form is inside an open shadow root. Kee finds the controls through the shadow root and
    // fills them like light-DOM controls.
    it("shadow-login.html: autofills a form inside an open shadow root", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/shadow-login.html`);

        await waitFor(async () => (await shadowValue(page, ["shadow-login-form"], "#password")) === "alice-pass-1", {
            description: "the password inside the shadow root to be autofilled",
            timeout: 10000
        });
    });

    // The same form, inside a second nested open shadow root.
    it("shadow-login.html?variant=nested: autofills a form inside nested open shadow roots", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/shadow-login.html?variant=nested`);

        await waitFor(
            async () => (await shadowValue(page, ["shadow-outer-form", "shadow-login-form"], "#password")) === "alice-pass-1",
            { description: "the password inside the nested shadow roots to be autofilled", timeout: 10000 }
        );
    });

    // The form is added to a shadow root one second after load. The body observer does not see
    // inside shadow roots, so the rescan comes from the added web component (page.ts).
    it("shadow-late.html: autofills a form added to a shadow root after the page loaded", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/shadow-late.html`);

        await waitFor(async () => (await shadowValue(page, ["late-login-form"], "#password")) === "alice-pass-1", {
            description: "the password inside the late-added shadow root to be autofilled",
            timeout: 10000
        });
    });

    // A form inside a closed details (a light-DOM ancestor outside the shadow root) is hidden, so
    // the autofill is held back until a click reveals it, as for hidden-login.html.
    it("shadow-collapsed.html: does not autofill a shadow form in a closed details before a click", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/shadow-collapsed.html`);

        await quietWindow(3000);
        expect(await shadowValue(page, ["shadow-login-form"], "#password")).toBe("");
        expect(await shadowValue(page, ["shadow-login-form"], "#username")).toBe("");
    });

    it("shadow-collapsed.html: fills the shadow form after a click opens the details", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/shadow-collapsed.html`);
        await quietWindow(1500);

        await page.click("#more-summary");
        await waitFor(async () => (await shadowValue(page, ["shadow-login-form"], "#password")) === "alice-pass-1", {
            description: "the shadow form to be autofilled after the details opened",
            timeout: 8000
        });
    });

    // B2: works today. Step 1 has a single autocomplete=username
    // field, and Kee fills the username into it. Kept as a regression test.
    it("two-step.html step 1: fills the username into the single autocomplete=username field", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/two-step.html`);

        await waitFor(async () => (await fieldValue(page, "#email")) === "alice", {
            description: "the username to be filled into the e-mail field on step 1",
            timeout: 10000
        });
    });

    // B2: the first page of a two-step login has one field, marked only by autocomplete=username
    // (no password field, no type=email, unhelpful name and label). Kee treats it as a login form.
    it("two-step-text.html: fills the username into the single autocomplete=username field", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/two-step-text.html`);

        await waitFor(async () => (await fieldValue(page, "#f1")) === "alice", {
            description: "the username to be filled into the autocomplete=username field",
            timeout: 10000
        });
    });

    // B2: a password-less login form is never auto-submitted (the project's decision), even when the
    // entry asks for auto-submit. The fill is waited for first, so this fails if the form is filled
    // and then submitted, not merely if nothing happens.
    it("two-step-text.html: fills the field but does not submit, even when the entry asks for auto-submit", async () => {
        const vault = siteVault(site.origin, "alice", "alice-pass-1");
        vault[0].entries[0].behaviour = "AlwaysAutoFillAlwaysAutoSubmit";
        await session.connectVault({ features: V2, databases: vault });
        const page = await session.openUrl(`${site.origin}/two-step-text.html`);

        await waitFor(async () => (await fieldValue(page, "#f1")) === "alice", {
            description: "the username to be filled before checking for a submit",
            timeout: 10000
        });
        await quietWindow(2000);
        expect(page.url()).toContain("/two-step-text.html");
    });

    // B2: the same, with the global "when Kee chooses a form" setting on Fill and submit.
    it("two-step-text.html: fills the field but does not submit, with the global auto-submit setting on", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        await setAutoSubmitSetting(session, true);
        const page = await session.openUrl(`${site.origin}/two-step-text.html`);
        try {
            await waitFor(async () => (await fieldValue(page, "#f1")) === "alice", {
                description: "the username to be filled before checking for a submit",
                timeout: 10000
            });
            await quietWindow(2000);
            expect(page.url()).toContain("/two-step-text.html");
        } finally {
            // Close the page before restoring the setting. Opening and closing the settings page
            // makes this page the foreground tab again, which triggers a rescan of it.
            await page.close();
            await setAutoSubmitSetting(session, false);
        }
    });

    // B2: a plain search box (no autocomplete hint, name q) is not a login form, so it stays empty.
    it("search.html: a plain text search box is not treated as a login form", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/search.html`);

        await quietWindow(3000);
        expect(await fieldValue(page, "#q")).toBe("");
    });

    // B3 (was expected to start working): works today. The username is found by its German label
    // alone (no autocomplete or type=email hint). Kept as a regression test.
    it("labels-de.html: fills a username found only by its German label (Benutzername)", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-de.html`);

        await waitFor(async () => (await fieldValue(page, "#benutzer")) === "alice", {
            description: "the username to be filled into the German username field",
            timeout: 10000
        });
    });

    // B3 (was expected to start working): works today, as above, with a French label and name.
    it("labels-fr.html: fills a username found only by its French label (Identifiant)", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-fr.html`);

        await waitFor(async () => (await fieldValue(page, "#identifiant")) === "alice", {
            description: "the username to be filled into the French username field",
            timeout: 10000
        });
    });

    // B3 (was expected to start working): works today, as above, with a Spanish label and name.
    it("labels-es.html: fills a username found only by its Spanish label (Usuario)", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-es.html`);

        await waitFor(async () => (await fieldValue(page, "#usuario")) === "alice", {
            description: "the username to be filled into the Spanish username field",
            timeout: 10000
        });
    });

    // B3: the username has an opaque name and id, and is identified only by its label (Italian),
    // placeholder and aria-label (Russian), or label (Japanese). No autocomplete or type=email hint.
    it("labels-it.html: fills a username with an opaque name, found by its Italian label", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-it.html`);

        await waitFor(async () => (await fieldValue(page, "#f_i1")) === "alice", {
            description: "the username to be filled into the Italian username field",
            timeout: 10000
        });
    });

    it("labels-ru.html: fills a username with an opaque name, found by its Russian placeholder and aria-label", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-ru.html`);

        await waitFor(async () => (await fieldValue(page, "#f_r1")) === "alice", {
            description: "the username to be filled into the Russian username field",
            timeout: 10000
        });
    });

    it("labels-ja.html: fills a username with an opaque name, found by its Japanese label", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/labels-ja.html`);

        await waitFor(async () => (await fieldValue(page, "#f_j1")) === "alice", {
            description: "the username to be filled into the Japanese username field",
            timeout: 10000
        });
    });

    // B3: a login-named field with another text field between it and the password. The login word
    // identifies the username, not the field nearest the password.
    it("opaque-between.html: fills the login-named field, not the extra text field before the password", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/opaque-between.html`);

        await waitFor(async () => (await fieldValue(page, "#login")) === "alice", {
            description: "the username to be filled into the login-named field",
            timeout: 10000
        });
        expect(await fieldValue(page, "#f_z3")).toBe("");
    });

    // B3: no hint of any kind on the username field, which sits right before the password.
    it("opaque-username.html: fills a username with no name, label or hint, just before the password", async () => {
        await session.connectVault({ features: V2, databases: siteVault(site.origin, "alice", "alice-pass-1") });
        const page = await session.openUrl(`${site.origin}/opaque-username.html`);

        await waitFor(async () => (await fieldValue(page, "#f_x9")) === "alice", {
            description: "the username to be filled into the opaque username field",
            timeout: 10000
        });
    });

    // ---------- write path: what is offered to save ----------

    it("login.html: a successful sign in offers to save the submitted login", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/login.html`);
        await typeInto(page, "#username", "alice");
        await typeInto(page, "#password", "alice-pass-1");
        await page.click("#sign-in");
        await waitFor(() => page.url().includes("welcome.html"), { description: "the welcome page after sign in" });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.fields.find(f => f.type === "password")?.value).toBe("alice-pass-1");
        expect(data.fields.find(f => f.type === "text")?.value).toBe("alice");
        expect(data.isRegistrationForm).toBe(false);
    });

    it("register.html: saves the e-mail as the username, not the Full name field", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/register.html`);
        await typeInto(page, "#full-name", "Erin Example");
        await typeInto(page, "#email", "erin@example.test");
        await typeInto(page, "#new-password", "erin-reg-pass-1");
        await typeInto(page, "#confirm-password", "erin-reg-pass-1");
        await page.click("#create");
        await waitFor(() => page.url().includes("welcome.html"), { description: "the welcome page after registering" });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.isRegistrationForm).toBe(true);
        const username = data.fields.find(f => f.type === "text");
        // The e-mail is the username. The Full name is also in the submitted data, but as a separate
        // field, never as the username.
        expect(username?.value).toBe("erin@example.test");
        expect(username?.name ?? "").not.toMatch(/full/i);
    });

    // B3: the Full name field has the generic name "name", which an exact-name list would take as the
    // username. The e-mail field has an opaque name and only its label says what it is.
    it("register-fullname.html: saves the e-mail (opaque name) as the username, never the generic name field", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/register-fullname.html`);
        await typeInto(page, "#name", "Erin Example");
        await typeInto(page, "#f_m1", "erin@example.test");
        await typeInto(page, "#f_p1", "erin-reg-pass-1");
        await typeInto(page, "#f_p2", "erin-reg-pass-1");
        await page.click("#create");
        await waitFor(() => page.url().includes("welcome.html"), { description: "the welcome page after registering" });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.isRegistrationForm).toBe(true);
        expect(data.fields[0]?.value).toBe("erin@example.test");
        expect(data.fields[0]?.value).not.toBe("Erin Example");
    });

    // B3, decision: a registration with only a Full name and passwords has no username. A name is not
    // an account identifier, so Kee saves the password alone (no username field first) and does not
    // use the name as the username. The name stays in the submitted fields, after the password.
    it("register-nameonly.html: offers a password-only save, with the Full name never first as the username", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/register-nameonly.html`);
        await typeInto(page, "#name", "Erin Example");
        await typeInto(page, "#f_p1", "erin-reg-pass-2");
        await typeInto(page, "#f_p2", "erin-reg-pass-2");
        await page.click("#create");
        await waitFor(() => page.url().includes("welcome.html"), { description: "the welcome page after registering" });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.fields[0]?.type).toBe("password");
        expect(data.fields[0]?.value).toBe("erin-reg-pass-2");
    });

    it("spa-login.html: after a wrong password and a retry, offers to save the second, correct attempt", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/spa-login.html`);
        await typeInto(page, "#username", "alice");
        await typeInto(page, "#password", "wrong-pass-0");
        await page.click("#sign-in");
        await waitFor(async () => !(await page.$eval("#error", el => (el as HTMLElement).hidden)), {
            description: "the wrong-password error on the same page"
        });
        // Still on the single page, with the form.
        expect(page.url()).toContain("spa-login.html");

        // A person takes more than a second to retype. Kee ignores a second submit of the same form
        // within DUPLICATE_SUBMIT_WINDOW_MS (1 s), which is meant for the click and submit of one attempt.
        await quietWindow(1500);
        await typeInto(page, "#password", "alice-pass-1");
        await page.click("#sign-in");
        await waitFor(() => page.$eval("#app h1", el => (el.textContent ?? "").includes("Welcome")), {
            description: "the welcome message in the single page"
        });
        const popup = await popupWithSubmittedPassword(session, "alice-pass-1");
        const data = await submittedData(popup);
        const password = data.fields.find(f => f.type === "password");
        expect(password?.value).toBe("alice-pass-1");
        expect(data.fields.some(f => f.value === "wrong-pass-0")).toBe(false);
    });

    it("masked-password.html: never offers to save the asterisks the page writes into the password field", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/masked-password.html`);
        await typeInto(page, "#username", "alice");
        await typeInto(page, "#password", "alice-pass-1");
        await page.click("#log-on");
        await waitFor(async () => (await page.$eval("#status", el => el.textContent ?? "")).includes("Logged on"), {
            description: "the banking page to confirm the log on"
        });
        // The page masks the field after the submit. Let Kee's submit handling finish before looking.
        await quietWindow(1500);
        expect(await fieldValue(page, "#password")).toMatch(/^\*+$/);

        const popup = await session.openPopupInBackground();
        // The popup receives the stored data just after it mounts. Give it time to arrive, so that
        // an empty read is not mistaken for "nothing was offered".
        await quietWindow(500);
        const data = await submittedData(popup);
        const values = (data?.fields ?? []).map(f => f.value ?? "");
        for (const value of values) expect(value).not.toMatch(/^\*+$/);
    });

    it("change-password.html: submits the new password, not the current one", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/change-password.html`);
        await typeInto(page, "#current-password", "carol-old-pass");
        await typeInto(page, "#new-password", "carol-new-pass-2");
        await typeInto(page, "#repeat-password", "carol-new-pass-2");
        await page.click("#change");
        await waitFor(async () => (await page.$eval("#status", el => el.textContent ?? "")).includes("changed"), {
            description: "the password change to be confirmed"
        });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.fields.some(f => f.value === "carol-new-pass-2")).toBe(true);
        expect(data.fields.some(f => f.value === "carol-old-pass")).toBe(false);
    });

    // Known gap: the password-change detection is not implemented. formSaving.ts says "have not yet
    // implemented reliable password change feature", and three password fields are always treated
    // as not a change form. Change it to it when that is implemented.
    it.fails("TODO: change-password.html: is recorded as a password change form (isPasswordChangeForm)", async () => {
        await session.connectVault({ features: V2, databases: unrelatedVault() });
        const page = await session.openUrl(`${site.origin}/change-password.html`);
        await typeInto(page, "#current-password", "carol-old-pass");
        await typeInto(page, "#new-password", "carol-new-pass-3");
        await typeInto(page, "#repeat-password", "carol-new-pass-3");
        await page.click("#change");
        await waitFor(async () => (await page.$eval("#status", el => el.textContent ?? "")).includes("changed"), {
            description: "the password change to be confirmed"
        });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.isPasswordChangeForm).toBe(true);
    });

    it("change-password.html?variant=elsewhere: the old password fails, the new one works and offers an update", async () => {
        await session.connectVault({
            features: V2,
            databases: siteVault(site.origin, "dave", "dave-old-pass", "Dave login")
        });
        const page = await session.openUrl(`${site.origin}/change-password.html?variant=elsewhere`);
        // The stored (old) password is filled first, and it is wrong now.
        await waitFor(async () => (await fieldValue(page, "#elsewhere-password")) === "dave-old-pass", {
            description: "the old password to be autofilled on the elsewhere variant"
        });
        await page.click("#sign-in");
        await waitFor(async () => !(await page.$eval("#error-elsewhere", el => (el as HTMLElement).hidden)), {
            description: "the error for the old password"
        });

        await typeInto(page, "#elsewhere-password", "dave-new-pass");
        await page.click("#sign-in");
        await waitFor(() => page.url().includes("welcome.html"), { description: "the welcome page after the new password" });

        const popup = await session.openPopupWithSubmittedData();
        const data = await submittedData(popup);
        expect(data.fields.some(f => f.value === "dave-new-pass")).toBe(true);
        expect(data.updateTarget).not.toBeNull();
    });
});
