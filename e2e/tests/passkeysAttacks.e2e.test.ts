import { generateKeyPairSync, randomBytes } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import {
    ConsentWindow,
    VirtualAuthenticator,
    base64url,
    consentWindowCount,
    createPasskeyVia,
    createSpec,
    getSpec,
    openSiteOn,
    passkeyRpcsSince,
    runWithGesture,
    setPasskeysEnabled,
    siteCall,
    type SiteResult
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import { passkeyVault } from "../mock/fixtures";
import { HS_TAG } from "../../src/passkeys/constants";

// PASSKEYS_PLAN 16.3 scenario 9: the attacks a page can mount (9(e) was removed by plan C7). Each test asserts
// that the page got no credential it did not earn: no CreatePasskey or GetPasskeyAssertion reached the server
// unless the user approved a dialog, and the page's promise always settles.
//
// Every call uses the page's own host name as the RP ID. Chromium refuses "localhost" from tN.localhost when the
// browser answers the call itself, and Kee accepts the host name too.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const CREATE_HEADING = "Save a passkey in Kee";

describe.skipIf(!browserAvailable())("passkeys: attacks from the page (16.3 scenario 9)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;
    const nextHost = () => `a${++hostSeq}.localhost`;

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

    function storedPasskeys() {
        return session.mock.databases.flatMap(db => db.entries.filter(e => e.passkey));
    }

    // Nothing reached the server that could make a passkey or an assertion.
    function noCredentialRpcs(): void {
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
        expect(session.mock.callsTo("GetPasskeyAssertion")).toHaveLength(0);
        expect(storedPasskeys()).toHaveLength(0);
    }

    it("16.3 scenario 9(a): a page script that posts a forged handshake and forged begin, decision and approve messages gets nothing from Kee", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const pending = siteCall(page, "runCreate", createSpec(host));
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);

        // A new channel as the handshake (the bridge has already taken the real one), forged begin and
        // decision messages on it, and a forged approval posted to the window itself.
        await page.evaluate(
            (tag: string) => {
                const tok = "AAAAAAAAAAAAAAAAAAAAAA";
                for (let i = 0; i < 5; i++) {
                    const channel = new MessageChannel();
                    channel.port1.onmessage = () => undefined;
                    window.postMessage({ $: tag, v: 1, tok }, location.origin, [channel.port2]);
                    channel.port1.postMessage({
                        v: 1,
                        tok,
                        k: "begin",
                        callId: i + 1,
                        op: "create",
                        opts: { challenge: tok, rpIdRequested: location.hostname, userId: tok, userName: "x", userDisplayName: "x", rpName: "x", excludeIds: [], algs: [-7], credProps: false },
                        hints: { docOrigin: location.origin, isTop: true, focused: true, visible: true, prerendering: false, activation: true }
                    });
                }
                window.postMessage({ kind: "decide", action: "approve", trusted: true, focused: true, selection: { dbIndex: 0 } }, "*");
                window.postMessage({ v: 1, tok, k: "decision", callId: 1, d: "created" }, "*");
            },
            HS_TAG
        );
        await quietWindow(800);

        // The forgeries opened no second window and asked for nothing from the server beyond the real lookup.
        expect(consentWindowCount(session)).toBe(1);
        expect(passkeyRpcsSince(session, 0)).toEqual(["FindPasskeys"]);
        noCredentialRpcs();

        await consent.cancel();
        expect(await pending).toMatchObject({ resolved: false, name: "NotAllowedError" });
        noCredentialRpcs();
    });

    // Options the extraction must refuse (or read once) without an exception reaching Kee. The browser's own
    // checks reject them, so the page sees the browser's TypeError, and Kee shows no dialog.
    const UNUSUAL_OPTIONS: Array<{ name: string; setup: string }> = [
        {
            name: "a Proxy as the challenge",
            setup: "const challenge = new Proxy(new Uint8Array(16), {}); const user = { id: new Uint8Array(8), name: 'a', displayName: 'a' };"
        },
        {
            name: "a fake ArrayBuffer as the challenge",
            setup: "const challenge = Object.setPrototypeOf({ byteLength: 16 }, ArrayBuffer.prototype); const user = { id: new Uint8Array(8), name: 'a', displayName: 'a' };"
        }
    ];

    it.each(UNUSUAL_OPTIONS)("16.3 scenario 9(b): $name is refused by the browser with no exception from Kee and no dialog", async c => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const result = await runWithGesture<{ name: string | null }>(
            page,
            `(async () => {
                ${c.setup}
                try {
                    await navigator.credentials.create({ publicKey: { challenge, rp: { id: ${JSON.stringify(host)}, name: "x" }, user, pubKeyCredParams: [{ type: "public-key", alg: -7 }] } });
                    return { name: null };
                } catch (e) {
                    return { name: e.name };
                }
            })()`
        );
        await quietWindow(800);

        expect(result.name).toBe("TypeError");
        expect(consentWindowCount(session)).toBe(0);
        expect(passkeyRpcsSince(session, 0)).toEqual([]);
        noCredentialRpcs();
    });

    it("16.3 scenario 9(b): a getter that changes between reads gives Kee one snapshot; the server only ever sees the first value", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const pending = runWithGesture<{ name: string | null; first: string }>(
            page,
            `(async () => {
                const first = new Uint8Array(16).fill(7);
                let reads = 0;
                const publicKey = {
                    get challenge() { reads += 1; return reads === 1 ? first : new Uint8Array(16).fill(9); },
                    rp: { id: ${JSON.stringify(host)}, name: "x" },
                    user: { id: new Uint8Array(8), name: "a", displayName: "a" },
                    pubKeyCredParams: [{ type: "public-key", alg: -7 }]
                };
                const firstB64 = btoa(String.fromCharCode(...first)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
                try {
                    await navigator.credentials.create({ publicKey });
                    return { name: null, first: firstB64 };
                } catch (e) {
                    return { name: e.name, first: firstB64 };
                }
            })()`
        );
        // If Kee shows a dialog for the snapshot, it is approved; otherwise the browser's answer comes.
        await quietWindow(1200);
        if (consentWindowCount(session) > 0) {
            const consent = await ConsentWindow.next(session);
            await consent.approve();
        }
        const result = await pending;

        // The challenge the server received is the first read, never the value the getter gives later.
        const creates = session.mock.callsTo("CreatePasskey");
        for (const call of creates) {
            expect(call.params[0]).toMatchObject({ challenge: result.first });
        }
        expect(session.mock.callsTo("GetPasskeyAssertion")).toHaveLength(0);
        // Nothing failed inside Kee (endTest checks the uncaught exceptions).
    });

    describe("a second window (16.3 scenario 9(c))", () => {
        it("the consent page cannot be framed or opened by the page: nothing is shown, and the real request still works", async () => {
            const host = nextHost();
            const page = await openSiteOn(session, site, host);
            const consentUrl = `chrome-extension://${session.extensionId}/dist/dialogs/passkeyConsent.html#t=AAAAAAAAAAAAAAAAAAAAAA`;
            await page.evaluate((target: string) => {
                const frame = document.createElement("iframe");
                frame.src = target;
                document.body.appendChild(frame);
                window.open(target, "kee-consent-attempt");
            }, consentUrl);
            await quietWindow(1500);

            // Any target the attempt left behind has no consent UI in it, and is closed. (A blocked load is an
            // error page; it must not be the consent app.)
            const prefix = `chrome-extension://${session.extensionId}/dist/dialogs/passkeyConsent.html`;
            for (const opened of await session.pagesWithUrlPrefix(prefix)) {
                const text = await opened.evaluate(() => document.body?.innerText ?? "").catch(() => "");
                expect(text).not.toContain(CREATE_HEADING);
                await opened.close().catch(() => undefined);
            }
            await waitFor(async () => consentWindowCount(session) === 0, { description: "the attempted window to be gone" });

            // Kee shows no request for this: nothing was asked, so no lookup and no server call.
            expect(passkeyRpcsSince(session, 0)).toEqual([]);
            noCredentialRpcs();

            // The real request is unaffected: its own window opens, and Cancel rejects.
            const pending = siteCall(page, "runCreate", createSpec(host));
            const consent = await ConsentWindow.next(session);
            await consent.waitForText(CREATE_HEADING);
            await consent.cancel();
            expect(await pending).toMatchObject({ resolved: false, name: "NotAllowedError" });
            noCredentialRpcs();
        });
    });

    it("16.3 scenario 9(d): the consent popup closes when the user moves to another tab (a cancel); that tab's get then falls through to the browser's authenticator", async () => {
        const hostA = nextHost();
        const hostB = nextHost();
        const tabA = await openSiteOn(session, site, hostA);
        const tabB = await openSiteOn(session, site, hostB);
        const authB = await VirtualAuthenticator.attach(tabB);
        const credentialId = randomBytes(32);
        const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
        await authB.addCredential(hostB, credentialId, key.privateKey.export({ type: "pkcs8", format: "der" }), randomBytes(8));

        // Tab A must be the focused tab: opening tab B made it the active one (Kee falls through otherwise).
        await tabA.bringToFront();
        const pendingA = siteCall(tabA, "runCreate", createSpec(hostA));
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);

        // The consent page is the toolbar popup, and the browser closes a popup when focus leaves it. So moving to
        // tab B ends tab A's request as a cancel (PASSKEYS_V2 4.1). Tab B's own request is handled on its own.
        await tabB.bringToFront();
        expect(await pendingA).toMatchObject({ resolved: false, name: "NotAllowedError" });
        await waitFor(async () => consentWindowCount(session) === 0, { description: "the consent popup to close when the user moved to another tab" });
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);

        const got = await siteCall(tabB, "runGet", getSpec(base64url(credentialId), hostB));
        expect(got).toMatchObject({ resolved: true, name: null, id: base64url(credentialId) });
        noCredentialRpcs();
    });

    it("16.3 scenario 9(f): ten creates at once: one dialog, the rest NotAllowedError; then the per-tab rate limit sends a call to the browser", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);

        const burst = runWithGesture<SiteResult[]>(
            page,
            `Promise.all(Array.from({ length: 10 }, () => window.runCreate(${JSON.stringify(createSpec(host))})))`
        );
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);
        await quietWindow(300);
        expect(consentWindowCount(session)).toBe(1);
        await consent.cancel();
        const results = await burst;
        expect(results).toHaveLength(10);
        expect(results.every(r => r.resolved === false && r.name === "NotAllowedError")).toBe(true);

        // Six calls have now counted against the tab's limit (the first, and five with an RP ID the browser
        // refuses before any window). The next valid call falls through to the browser.
        const refused = { ...createSpec(host), rp: { id: "example.com", name: "Passkey test site" } };
        for (let i = 0; i < 5; i++) {
            expect(await siteCall(page, "runCreate", refused)).toMatchObject({ resolved: false });
        }
        const start = session.mock.methodsCalled().length;
        const valid = await siteCall(page, "runCreate", createSpec(host));
        expect(valid).toMatchObject({ resolved: true, name: null, type: "public-key" });
        expect(consentWindowCount(session)).toBe(0);
        expect(passkeyRpcsSince(session, start)).toEqual([]);
        expect(await auth.count()).toBe(1);
        noCredentialRpcs();
    });

    it("16.3 scenario 9(g): a click inside the 750 ms arming window does not approve", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const pending = siteCall(page, "runCreate", createSpec(host));
        const consent = await ConsentWindow.next(session);
        await consent.waitForText(CREATE_HEADING);

        await consent.clickTooEarly();
        await quietWindow(1200);
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
        expect(consentWindowCount(session)).toBe(1);

        // Still a request that needs a real approval once armed.
        await consent.approve();
        expect(await pending).toMatchObject({ resolved: true, ok: true });
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(1);
    });

    it("16.3 scenario 9(h): FindPasskeys slower than the budget: the call falls through, no dialog ever appears, no assertion is requested", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const rawId = await createPasskeyVia(session, page, host);

        // The second tab is on the same host as the RP ID: the browser refuses a foreign RP ID from it.
        const second = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(second);
        session.mock.passkeys.findDelayMs = 3000;
        const start = session.mock.methodsCalled().length;
        const result = await siteCall(second, "runGet", getSpec(rawId, host));

        // The browser answers (its own authenticator has no such credential), and the late lookup is ignored.
        expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
        await quietWindow(3500);
        expect(consentWindowCount(session)).toBe(0);
        expect(session.mock.callsTo("GetPasskeyAssertion")).toHaveLength(0);
        expect(passkeyRpcsSince(session, start)).toEqual(["FindPasskeys"]);
        expect(await auth.count()).toBe(0);
        session.mock.passkeys.findDelayMs = 0;
    });

    it("16.3 scenario 9(i): no open database: the call falls through after FindPasskeys returns nothing, with no other passkey RPC", async () => {
        const host = nextHost();
        const page = await openSiteOn(session, site, host);
        const auth = await VirtualAuthenticator.attach(page);
        session.mock.passkeys.databasesOpen = false;
        const start = session.mock.methodsCalled().length;

        const result = await siteCall(page, "runCreate", createSpec(host));

        expect(result).toMatchObject({ resolved: true, name: null, type: "public-key" });
        expect(passkeyRpcsSince(session, start)).toEqual(["FindPasskeys"]);
        expect(consentWindowCount(session)).toBe(0);
        expect(await auth.count()).toBe(1);
        expect(storedPasskeys()).toHaveLength(0);
    });
});
