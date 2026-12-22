import { generateKeyPairSync, randomBytes } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Frame, Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    ConsentWindow,
    SAVE_TO,
    VirtualAuthenticator,
    base64url,
    pageSession,
    consentWindowCount,
    createPasskeyVia,
    createSpec,
    getSpec,
    openPlainSiteOn,
    openSiteOn,
    PASSKEY_ENTRY_TITLE,
    passkeyRpcsSince,
    setPasskeysEnabled,
    siteCall,
    storedPasskeysIn,
    type SiteResult
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";
import { defaultLoginFields } from "../mock/vaultModel";
import { fieldValue } from "../harness/saveFlow";

// PASSKEYS_PLAN 16.3 scenarios 3 to 8 and 10 to 10a: the browser fall-through, the consent window's
// own behaviour, server failures, and a worker that stops during a request. The attack scenarios of
// 9 are in passkeysAttacks.e2e.test.ts; the extension reload (11) in passkeysStale.e2e.test.ts.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const CREATE_HEADING = "Save a passkey in Kee";
const EXCLUDED_TEXT = "Kee already has a passkey for this account on this site.";
// A login page on the login test site: its entries match this URL.
const LOGIN_URL = "https://login.example.com/";
const WORK_GROUP_UUID = "d29yay1ncm91cC0wMDE=";

// Stops the extension's service worker, as the browser does when it shuts the worker down. Uses the page's
// shared DevTools session (see pageSession): another session's detach would disable the authenticator.
async function stopServiceWorker(page: Page): Promise<void> {
    const cdp = await pageSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
}

// Wakes the stopped worker the way a user does (the toolbar popup connects to it), so the next test starts
// with a running extension. Used after a test stops the worker.
async function wakeWorker(session: E2ESession): Promise<void> {
    const popup = await session.openPopup();
    await popup.close();
}

// Adds an iframe to the page and waits until its document has the site's functions.
async function addFrame(page: Page, frameId: string, frameSrc: string, allow: string): Promise<Frame> {
    await page.evaluate(
        (id: string, src: string, allowed: string) => {
            const frame = document.createElement("iframe");
            frame.id = id;
            frame.src = src;
            frame.allow = allowed;
            document.body.appendChild(frame);
        },
        frameId,
        frameSrc,
        allow
    );
    return waitFor(
        async () => {
            const frame = page.frames().find(f => f !== page.mainFrame() && f.url().startsWith(frameSrc));
            if (!frame) return null;
            const ready = await frame.evaluate(() => typeof (window as any).runCreate === "function").catch(() => false);
            return ready ? frame : null;
        },
        { description: `the iframe ${frameSrc} to load` }
    );
}

// Runs a site call in a frame as a user gesture: a trusted click inside the iframe starts it. Resolves with
// the call's result.
async function frameCall(page: Page, frame: Frame, frameId: string, siteFn: "runCreate" | "runGet", siteSpec: unknown): Promise<SiteResult> {
    await frame.evaluate(
        (name: string, arg: unknown) => {
            (window as any).__frameResult = undefined;
            window.addEventListener(
                "click",
                () => {
                    (window as any)[name](arg).then((r: unknown) => {
                        (window as any).__frameResult = r;
                    });
                },
                { once: true }
            );
        },
        siteFn,
        siteSpec
    );
    const element = await page.$(`#${frameId}`);
    const box = await element!.boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    return waitFor(() => frame.evaluate(() => (window as any).__frameResult ?? null) as Promise<SiteResult | null>, {
        timeout: 20000,
        description: `the ${siteFn} result in the iframe`
    });
}

describe.skipIf(!browserAvailable())("passkeys: fall-through, consent window and failures (16.3 scenarios 3-8, 10, 10a)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;

    const nextHost = () => `s${++hostSeq}.localhost`;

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

    it("16.3 scenario 3: 'Use browser or another device' falls through to the browser's own create, with the options the page asked for", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);
        const spec = createSpec(host);
        const pending = siteCall(page, "runCreate", spec);

        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);
        await consent.useBrowser();
        const result = await pending;

        // The browser's own result: its attestation is not Kee's (UV and AAGUID differ), so only the outcome is checked.
        expect(result, JSON.stringify(result)).toMatchObject({ resolved: true, name: null, type: "public-key" });
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close" });
        expect(passkeyRpcsSince(session, 0)).toEqual(["FindPasskeys"]);
        expect(storedPasskeysIn(session)).toHaveLength(0);

        // The browser's authenticator made the credential, for the RP ID and user the page asked for.
        const credentials = await auth.credentials();
        expect(credentials).toHaveLength(1);
        expect(credentials[0].rpId).toBe(host);
        expect(Buffer.from(credentials[0].userHandle as string, "base64").equals(Buffer.from(spec.user.id, "base64url"))).toBe(true);
    });

    // A call Kee must leave alone. The same call is made with the setting off (the browser's own answer)
    // and with the setting on; the outcome, the authenticator's count and the passkey RPCs must match.
    // spec(host) builds the call for the host's RP ID.
    const FALL_THROUGH: Array<{ name: string; fn: "runCreate" | "runGet"; spec: (host: string) => object; before?: "noFeature" | "passkey" }> = [
        { name: "the server does not advertise the passkey feature", fn: "runCreate", spec: host => createSpec(host), before: "noFeature" },
        { name: "no Kee passkey matches the allowed credential on get", fn: "runGet", spec: host => getSpec(base64url(randomBytes(32)), host), before: "passkey" },
        { name: "-7 is not offered in pubKeyCredParams", fn: "runCreate", spec: host => ({ ...createSpec(host), pubKeyCredParams: [{ type: "public-key", alg: -257 }] }) },
        { name: "attestation is direct", fn: "runCreate", spec: host => ({ ...createSpec(host), attestation: "direct" }) },
        { name: "the attachment is cross-platform", fn: "runCreate", spec: host => ({ ...createSpec(host), authenticatorAttachment: "cross-platform", timeout: 3000 }) },
        { name: "userVerification is required on get", fn: "runGet", spec: host => ({ ...getSpec(base64url(randomBytes(32)), host), userVerification: "required" }) },
        { name: "userVerification is required on create", fn: "runCreate", spec: host => ({ ...createSpec(host), authenticatorSelection: { userVerification: "required" } }) },
        { name: "the RP ID is not a suffix of the origin", fn: "runCreate", spec: host => ({ ...createSpec(host), rp: { id: "example.com", name: "Passkey test site" } }) }
    ];

    it("16.3 scenario 4: with the setting off, the page keeps the browser's functions and the authenticator answers", async () => {
        await setPasskeysEnabled(session, false);
        const host = nextHost();
        const page = await openPlainSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);
        const result = await siteCall(page, "runCreate", createSpec(host));
        expect(result).toMatchObject({ resolved: true, name: null, type: "public-key" });
        expect(await auth.count()).toBe(1);
        expect(passkeyRpcsSince(session, 0)).toEqual([]);
    });

    it.each(FALL_THROUGH)("16.3 scenario 4: falls through to the browser when $name", async c => {
        const host = nextHost();
        const spec = c.spec(host);

        // The browser's own answer: the setting off, no wrapper on the page.
        await setPasskeysEnabled(session, false);
        const offPage = await openPlainSiteOn(session, site, host);
        const offAuth = await VirtualAuthenticator.attach(offPage);
        const offResult = await siteCall(offPage, c.fn, spec);
        const offCount = await offAuth.count();

        // The same call with Kee on. Anything setup-related is done first.
        await setPasskeysEnabled(session, true);
        if (c.before === "noFeature") {
            await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2] });
        }
        if (c.before === "passkey") {
            await createPasskeyVia(session, await openSiteOn(session, site, host), host);
        }
        const onPage = await openSiteOn(session, site, host);
        const onAuth = await VirtualAuthenticator.attach(onPage);
        const start = session.mock.methodsCalled().length;
        const onResult = await siteCall(onPage, c.fn, spec);

        expect(consentWindowCount(session)).toBe(0);
        expect(onResult.resolved, JSON.stringify(onResult)).toBe(offResult.resolved);
        expect(onResult.name).toBe(offResult.name);
        expect(await onAuth.count()).toBe(offCount);
        // The only passkey RPC allowed is the lookup of a get that has no matching passkey.
        expect(passkeyRpcsSince(session, start)).toEqual(c.before === "passkey" ? ["FindPasskeys"] : []);
    });

    it("16.3 scenario 5: a cross-origin iframe and a same-origin iframe use the browser's own functions, with no dialog", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);
        const other = await startPasskeySite();
        try {
            const sameOrigin = await addFrame(page, "same", page.url(), "publickey-credentials-create *; publickey-credentials-get *");
            const crossOrigin = await addFrame(page, "cross", `${other.origin()}/`, "publickey-credentials-get *");

            for (const frame of [sameOrigin, crossOrigin]) {
                expect(await frame.evaluate(() => /\[native code\]/.test(Function.prototype.toString.call(CredentialsContainer.prototype.create)))).toBe(true);
            }

            const created = await frameCall(page, sameOrigin, "same", "runCreate", createSpec(host));
            expect(created, JSON.stringify(created)).toMatchObject({ resolved: true, name: null, type: "public-key" });
            expect(await auth.count()).toBe(1);

            // The cross-origin frame (localhost) may only get. Its credential is added to the browser's
            // authenticator directly, for the localhost RP ID, so the browser signs it.
            const crossId = randomBytes(32);
            const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
            await auth.addCredential("localhost", crossId, key.privateKey.export({ type: "pkcs8", format: "der" }), randomBytes(8));
            const got = await frameCall(page, crossOrigin, "cross", "runGet", getSpec(base64url(crossId)));
            expect(got, JSON.stringify(got)).toMatchObject({ resolved: true, name: null, id: base64url(crossId) });

            expect(consentWindowCount(session)).toBe(0);
            expect(passkeyRpcsSince(session, 0)).toEqual([]);
        } finally {
            await other.close();
        }
    });

    it("16.3 scenario 6: excludeCredentials with a Kee passkey: the dialog says it exists, OK rejects InvalidStateError", async () => {
        const page = await openSiteOn(session, site, nextHost());
        const rawId = await createPasskeyVia(session, page);

        const pending = siteCall(page, "runCreate", { ...createSpec(), excludeCredentials: [rawId] });
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(EXCLUDED_TEXT);
        await consent.approve();
        const result = await pending;

        expect(result).toMatchObject({ resolved: false, name: "InvalidStateError" });
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(1);
        expect(storedPasskeysIn(session)).toHaveLength(1);
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close after OK" });
    });

    // F2 (PASSKEYS_V2_PLAN 4.2): a create can add the passkey to an existing login entry for the site.
    it("16.3 scenario 7: a create adds the passkey to the existing login entry for the site, which keeps its password", async () => {
        const host = nextHost();
        const origin = site.origin(host);
        await session.connectVault({
            features: PASSKEY_FEATURES,
            databases: [
                {
                    name: "Personal",
                    fileName: "personal.kdbx",
                    active: true,
                    customIcons: [],
                    entries: [
                        {
                            uniqueID: "11111111111111111111111111111111",
                            title: "Existing login",
                            urls: [origin, LOGIN_URL],
                            behaviour: "Default",
                            authenticationMethods: ["password"],
                            fields: defaultLoginFields("alice", "secret"),
                            dbFileName: "personal.kdbx"
                        }
                    ]
                }
            ]
        });
        await setPasskeysEnabled(session, true);
        const page = await openSiteOn(session, site, host);

        const pending = siteCall(page, "runCreate", createSpec());
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);
        await consent.chooseRadio(SAVE_TO.existingEntry);
        await consent.waitForText("Existing login - alice");
        await consent.approve();
        const created = await pending;
        expect(created, JSON.stringify(created)).toMatchObject({ resolved: true, ok: true });
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close after saving" });

        // The one entry gained the passkey, the Passkey tag and "passkey" in its methods, and kept its password.
        const entries = session.mock.databases[0].entries;
        expect(entries).toHaveLength(1);
        const entry = entries[0];
        expect(entry.passkey).toBeDefined();
        expect(entry.fields.find(f => f.valuePath === "Password")?.storedValue).toBe("secret");
        expect(entry.authenticationMethods).toEqual(["password", "passkey"]);
        expect(entry.tags).toEqual(["Passkey"]);
        expect(entry.history).toHaveLength(1);
        const [create] = session.mock.callsTo("CreatePasskey");
        expect(create.params[0]).toMatchObject({ existingEntryUuid: entry.uniqueID });

        // Signs in with the passkey on that site.
        const signIn = siteCall(page, "runGet", getSpec(created.rawId as string));
        const approval = await ConsentWindow.next(session);
        await approval.waitForText("Sign in with a passkey");
        await approval.approve();
        const signedIn = await signIn;
        expect(signedIn, JSON.stringify(signedIn)).toMatchObject({ resolved: true, ok: true, reasons: [], id: created.rawId });

        // The stored password still fills the site's login form.
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "secret", {
            description: "the password of the entry to fill the login form"
        });
    });

    // F2: the "Save to" group. A new passkey entry goes into the group the user picks, not the root.
    it("16.3 scenario 7 (group picker): a new passkey entry goes into the group chosen in the consent window", async () => {
        const host = nextHost();
        await session.connectVault({
            features: PASSKEY_FEATURES,
            databases: [
                {
                    name: "Personal",
                    fileName: "personal.kdbx",
                    active: true,
                    customIcons: [],
                    groups: [{ uniqueID: WORK_GROUP_UUID, title: "Work" }],
                    entries: []
                }
            ]
        });
        await setPasskeysEnabled(session, true);
        const page = await openSiteOn(session, site, host);

        const pending = siteCall(page, "runCreate", createSpec());
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);
        expect(await consent.selectedOption(SAVE_TO.group)).toBe("Personal");
        await consent.chooseOption(SAVE_TO.group, "Personal / Work");
        expect(await consent.selectedOption(SAVE_TO.group)).toBe("Personal / Work");
        await consent.approve();
        const created = await pending;
        expect(created, JSON.stringify(created)).toMatchObject({ resolved: true, ok: true });
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close after saving" });

        const entry = session.mock.databases[0].entries.find(e => e.passkey);
        expect(entry?.title).toBe(PASSKEY_ENTRY_TITLE);
        expect(entry?.groupUuid).toBe(WORK_GROUP_UUID);
        const [create] = session.mock.callsTo("CreatePasskey");
        expect(create.params[0]).toMatchObject({ parentGroupUuid: WORK_GROUP_UUID });
    });

    describe("a server error after the user approved (16.3 scenario 8)", () => {
        it("'Try the browser instead' falls through to the browser's own create", async () => {
            const host = nextHost();
            const page = await openSiteOn(session, site, host);
            const auth = await VirtualAuthenticator.attach(page);
            session.mock.passkeys.failNext = "PASSKEY_STORAGE_FAILED";

            const pending = siteCall(page, "runCreate", createSpec(host));
            const consent = await ConsentWindow.next(session);
            await consent.approve();
            await consent.waitForError();
            await consent.useBrowser();
            const result = await pending;

            expect(result, JSON.stringify(result)).toMatchObject({ resolved: true, name: null, type: "public-key" });
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(1);
            expect(storedPasskeysIn(session)).toHaveLength(0);
            expect(await auth.count()).toBe(1);
            await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close" });
        });

        it("'Close' rejects NotAllowedError and stores nothing", async () => {
            const page = await openSiteOn(session, site, nextHost());
            session.mock.passkeys.failNext = "PASSKEY_STORAGE_FAILED";

            const pending = siteCall(page, "runCreate", createSpec());
            const consent = await ConsentWindow.next(session);
            await consent.approve();
            await consent.waitForError();
            await consent.close();
            const result = await pending;

            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(1);
            expect(storedPasskeysIn(session)).toHaveLength(0);
            await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close after Close" });
        });
    });

    describe("the worker stops while a request is in progress (16.3 scenario 10)", () => {
        it("the worker stops while the dialog is open: NotAllowedError, only the minimal record is stored, and the window closes", async () => {
            const page = await openSiteOn(session, site, nextHost());
            const pending = siteCall(page, "runCreate", createSpec());
            const consent = await ConsentWindow.next(session);
            await consent.waitForText(CREATE_HEADING);

            // The stored record has the minimal keys only (PASSKEYS_PLAN 9.4, SI-23).
            const records = await session.serviceWorkerEval<Record<string, Record<string, unknown>>>(
                "chrome.storage.session.get('passkeyRequests').then(r => r.passkeyRequests ?? {})"
            );
            const list = Object.values(records);
            expect(list).toHaveLength(1);
            expect(Object.keys(list[0]).sort()).toEqual([
                "createdAt",
                "dialogWindowId",
                "expiresAt",
                "op",
                "overrideTabId",
                "requestId",
                "rpId",
                "state",
                "tabId"
            ]);
            expect(list[0].state).toBe("awaitingUser");

            await stopServiceWorker(page);
            const result = await pending;
            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
            // The window closes itself when its port goes with the worker (passkeyConsentSession onDisconnect).
            await waitFor(async () => consentWindowCount(session) === 0, { timeout: 5000, description: "the consent window to close when the worker stops" });

            // A restart clears the request record (9.4): nothing is left to resume.
            await wakeWorker(session);
            const stored = await session.serviceWorkerEval<Record<string, unknown>>(
                "chrome.storage.session.get('passkeyRequests').then(r => r.passkeyRequests ?? {})"
            );
            expect(Object.keys(stored)).toHaveLength(0);
        });

        it("the worker stops before the dialog (during the lookup): the call falls through to the browser", async () => {
            const host = nextHost();
            const page = await openSiteOn(session, site, host);
            const auth = await VirtualAuthenticator.attach(page);
            session.mock.passkeys.findDelayMs = 2000;

            const pending = siteCall(page, "runCreate", createSpec(host));
            await quietWindow(400);
            await stopServiceWorker(page);
            const result = await pending;

            expect(result).toMatchObject({ resolved: true, name: null, type: "public-key" });
            expect(consentWindowCount(session)).toBe(0);
            expect(await auth.count()).toBe(1);
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
            // The held FindPasskeys is answered after the delay. Wait for that reply, so that no relay is still
            // in flight when the next test reloads the vault page.
            await waitFor(() => session.mock.callsTo("FindPasskeys").length > 0, { timeout: 5000, description: "the held FindPasskeys reply" });
            session.mock.passkeys.findDelayMs = 0;
            await wakeWorker(session);
        });
    });

    describe("the consent window's own close and the tab's navigation (16.3 scenario 10a)", () => {
        it("the user closes the consent window with its close button: NotAllowedError, nothing is stored", async () => {
            const page = await openSiteOn(session, site, nextHost());
            const pending = siteCall(page, "runCreate", createSpec());
            const consent = await ConsentWindow.next(session);
            await consent.waitForText(CREATE_HEADING);
            await consent.closeWindow();
            const result = await pending;

            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
            expect(storedPasskeysIn(session)).toHaveLength(0);
        });

        it("the originating tab navigates while the window is open: the window closes and no request follows", async () => {
            const host = nextHost();
            const origin = site.origin(host);
            const page = await openSiteOn(session, site, host);
            siteCall(page, "runCreate", createSpec()).catch(() => undefined);
            const consent = await ConsentWindow.next(session);
            await consent.waitForText(CREATE_HEADING);

            await page.goto(`${origin}/elsewhere`, { waitUntil: "domcontentloaded" });
            await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent window to close when the tab navigates" });
            await quietWindow(1000);
            expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
            expect(storedPasskeysIn(session)).toHaveLength(0);
        });
    });
});
