import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CDPSession, Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";

// PASSKEYS_PLAN 16.3 scenario 4 (fall-through) and the WP5 acceptance check. Kee's passkey wrapper must not
// change what a page sees when Kee has no passkey to offer: navigator.credentials.create and get still reach
// the browser's own virtual authenticator (CDP WebAuthn), and the capability checks keep their answers.
// The passkey setting has no UI yet, so the test writes passkeysEnabled into the stored configuration.

const PASSKEY_RPCS = ["FindPasskeys", "CreatePasskey", "GetPasskeyAssertion"];

// Sets passkeysEnabled in the stored configuration (one page, same format ConfigManager reads).
async function setPasskeysEnabled(session: E2ESession, enabled: boolean): Promise<void> {
    const page = await session.openUrl(`chrome-extension://${session.extensionId}/dist/settings/index.html`);
    try {
        await page.evaluate(async (flag: boolean) => {
            const count = (await chrome.storage.local.get("keeConfigPageCount"))["keeConfigPageCount"] as number;
            let text = "";
            for (let i = 0; i < count; i++) {
                text += (await chrome.storage.local.get("keeConfigPage" + i))["keeConfigPage" + i] ?? "";
            }
            const config = JSON.parse(text);
            config.passkeysEnabled = flag;
            await chrome.storage.local.set({ keeConfigPageCount: 1, keeConfigPage0: JSON.stringify(config) });
        }, enabled);
    } finally {
        await page.close().catch(() => undefined);
    }
}

// Runs an expression in the page's main world as if from a user gesture, and returns its value.
async function run(cdp: CDPSession, expression: string): Promise<any> {
    const result = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
    });
    if (result.exceptionDetails) throw new Error(`page expression failed: ${result.exceptionDetails.text}`);
    return result.result.value;
}

// True when the page's create or get is the browser's own function.
const NATIVE_CHECK = `(() => {
    const d = Object.getOwnPropertyDescriptor(CredentialsContainer.prototype, "create");
    return /\\[native code\\]/.test(Function.prototype.toString.call(d.value));
})()`;

const CAPABILITIES = `(async () => ({
    platform: await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
    conditional: await PublicKeyCredential.isConditionalMediationAvailable()
}))()`;

function createExpression(extra = ""): string {
    return `(async () => {
        try {
            const cred = await navigator.credentials.create({ publicKey: {
                challenge: crypto.getRandomValues(new Uint8Array(16)),
                rp: { id: location.hostname, name: "Login test" },
                user: { id: new Uint8Array([1, 2, 3, 4]), name: "alice", displayName: "Alice" },
                pubKeyCredParams: [{ type: "public-key", alg: -7 }],
                authenticatorSelection: { residentKey: "required" },
                timeout: 20000 ${extra}
            } });
            return { ok: true, type: cred.type, rawId: Array.from(new Uint8Array(cred.rawId)), instance: cred instanceof PublicKeyCredential };
        } catch (e) { return { ok: false, name: e.name }; }
    })()`;
}

function getExpression(rawId: number[]): string {
    return `(async () => {
        try {
            const cred = await navigator.credentials.get({ publicKey: {
                challenge: crypto.getRandomValues(new Uint8Array(16)),
                rpId: location.hostname,
                allowCredentials: [{ type: "public-key", id: new Uint8Array(${JSON.stringify(rawId)}) }],
                timeout: 20000
            } });
            return { ok: true, type: cred.type, instance: cred instanceof PublicKeyCredential };
        } catch (e) { return { ok: false, name: e.name }; }
    })()`;
}

// UNVERIFIED: this file was written while port 8087 (the mock Kee Vault's fixed port) was held by another
// process, so it has never run. It is skipped until it has passed once. To enable: change `describe.skip`
// back to `describe.skipIf(!browserAvailable())`, run `npm run test:e2e:build` and fix what fails.
describe.skip("passkeys: fall-through to the browser's authenticator", () => {
    let session: E2ESession;
    let page: Page;
    let cdp: CDPSession;
    let authenticatorId: string;
    let baseline: { platform: boolean; conditional: boolean };


    beforeAll(async () => {
        session = await E2ESession.start();
        await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2] });
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    async function openWithAuthenticator(): Promise<void> {
        page = await session.openLoginPage("/login");
        cdp = await page.createCDPSession();
        await cdp.send("WebAuthn.enable", { enableUI: false });
        const added = await cdp.send("WebAuthn.addVirtualAuthenticator", {
            options: {
                protocol: "ctap2",
                transport: "internal",
                hasResidentKey: true,
                hasUserVerification: true,
                isUserVerified: true,
                automaticPresenceSimulation: true
            }
        });
        authenticatorId = added.authenticatorId;
    }

    async function credentialCount(): Promise<number> {
        const result = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
        return result.credentials.length;
    }

    async function openWithWrapper(): Promise<void> {
        await setPasskeysEnabled(session, true);
        await openWithAuthenticator();
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitFor(async () => (await run(cdp, NATIVE_CHECK)) === false, {
            description: "the MAIN-world wrapper to be installed on the page"
        });
    }

    it("with the setting off, the page keeps the native functions and the browser's authenticator answers", async () => {
        await setPasskeysEnabled(session, false);
        await openWithAuthenticator();
        expect(await run(cdp, NATIVE_CHECK)).toBe(true);

        const created = await run(cdp, createExpression());
        expect(created).toMatchObject({ ok: true, type: "public-key", instance: true });
        expect(await credentialCount()).toBe(1);

        baseline = await run(cdp, CAPABILITIES);
        expect(baseline).toEqual({ platform: true, conditional: expect.any(Boolean) });
        expect(session.mock.callsTo("FindPasskeys")).toHaveLength(0);
    });

    it("with the setting on and no capable server, create and get still reach the browser and no passkey RPC is sent", async () => {
        await openWithWrapper();

        const created = await run(cdp, createExpression());
        expect(created).toMatchObject({ ok: true, type: "public-key", instance: true });
        expect(await credentialCount()).toBe(1);
        const got = await run(cdp, getExpression(created.rawId));
        expect(got).toMatchObject({ ok: true, type: "public-key", instance: true });

        for (const method of PASSKEY_RPCS) {
            expect(session.mock.callsTo(method), method).toHaveLength(0);
        }
    });

    it("the capability checks keep the browser's answers with the wrapper installed", async () => {
        await openWithWrapper();
        expect(await run(cdp, CAPABILITIES)).toEqual(baseline);
    });

    it("a request the wrapper leaves to the browser (attestation direct) reaches the authenticator unchanged", async () => {
        await openWithWrapper();
        const result = await run(cdp, createExpression(', attestation: "direct"'));
        expect(result).toMatchObject({ ok: true, type: "public-key" });
        expect(await credentialCount()).toBe(1);
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
    });
});
