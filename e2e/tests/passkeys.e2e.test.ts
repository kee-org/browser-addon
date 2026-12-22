import { randomBytes } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import {
    ConsentWindow,
    setPasskeysEnabled,
    siteCall,
    wrapperInstalled,
    type SiteResult
} from "../harness/passkeyDriver";
import { startPasskeySite, type PasskeySite } from "../mock/passkeySite";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS } from "../mock/keeVaultMock";
import type { PasskeyCorruption } from "../mock/passkeyModel";
import { passkeyVault } from "../mock/fixtures";

// PASSKEYS_PLAN 16.3 e2e scenarios and the WP7 mutation checks. The page is a localhost site
// (passkeySite.ts) that verifies every result itself; the mock KeePassRPC is passkeyModel.ts.
// Each test uses its own host name (t1.localhost, t2.localhost, ...), so the extension's per-origin
// limits on requests and declines do not carry from one test to the next.

const PASSKEY_FEATURES = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2, FEATURE_PASSKEYS];
const RP_ID = "localhost";
const PASSKEY_METHODS = ["FindPasskeys", "CreatePasskey", "GetPasskeyAssertion"];
const ENTRY_TITLE = "Passkey test site (Passkey)";
const USER_NAME = "alice@example.test";

function base64url(bytes: Buffer): string {
    return bytes.toString("base64url");
}

function createSpec(challenge = base64url(randomBytes(32))) {
    return {
        rp: { id: RP_ID, name: "Passkey test site" },
        user: { id: base64url(randomBytes(16)), name: USER_NAME, displayName: "Alice" },
        challenge
    };
}

function getSpec(rawId: string, challenge = base64url(randomBytes(32))) {
    return { rpId: RP_ID, challenge, allowCredentials: [rawId] };
}

// True when the popup card with this title shows the Passkey chip.
async function passkeyChipOn(popup: Page, title: string): Promise<boolean> {
    return popup.$$eval(
        ".v-card",
        (cards, wanted) =>
            cards.some(card => {
                const cardTitle = (card.querySelector("span.text-truncate") as HTMLElement | null)?.textContent?.trim() ?? "";
                return cardTitle === wanted && !!card.querySelector(".kee-passkey-chip");
            }),
        title
    );
}

describe.skipIf(!browserAvailable())("passkeys (WP7 mock, site, consent window)", () => {
    let session: E2ESession;
    let site: PasskeySite;
    let hostSeq = 0;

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

    // Opens the site on a fresh host name and waits until Kee's wrapper is on the page.
    async function openSite(): Promise<{ page: Page; origin: string }> {
        const origin = site.origin(`t${++hostSeq}.localhost`);
        const page = await session.openUrl(`${origin}/`);
        await waitFor(() => wrapperInstalled(page), { description: "Kee's passkey wrapper on the test site" });
        return { page, origin };
    }

    function storedPasskeys() {
        return session.mock.databases.flatMap(db => db.entries.filter(e => e.passkey));
    }

    // Registers a passkey through the consent window and returns its raw id (base64url).
    async function createPasskey(page: Page): Promise<string> {
        const pending = siteCall(page, "runCreate", createSpec());
        const consent = await ConsentWindow.next(session);
        await consent.approve();
        const created = await pending;
        expect(created, JSON.stringify(created)).toMatchObject({ resolved: true, ok: true, reasons: [] });
        // The popup closes a moment after the result; a get that starts now must not attach to it.
        await waitFor(() => consent.isClosed(), { description: "the setup consent page to close" });
        return created.rawId as string;
    }

    it("V2-C2: after the session connects, the extension asks the server for its passkey capabilities with no parameters", async () => {
        // connectVault() has already waited for the database list. The capabilities call follows that refresh,
        // so wait for it rather than reading the mock once.
        const capabilities = await waitFor(() => session.mock.callsTo("GetPasskeyCapabilities")[0], {
            description: "a GetPasskeyCapabilities call after the session connected"
        });
        expect(capabilities.params).toEqual([]);
        const listed = session.mock.methodsCalled().indexOf("AllDatabasesAndIcons");
        expect(listed).toBeGreaterThanOrEqual(0);
        expect(session.mock.methodsCalled().indexOf("GetPasskeyCapabilities")).toBeGreaterThan(listed);
    });

    it("scenario 1: creates a passkey stored in the mock vault, finds it in popup search, and signs in with it (verified in the page)", async () => {
        const { page, origin } = await openSite();
        const spec = createSpec();
        const pending = siteCall(page, "runCreate", spec);

        const consent = await ConsentWindow.next(session);
        await consent.waitForText("Save a passkey in Kee");
        await consent.approve();
        const created = await pending;

        // The page verified the attestation object, the COSE key and getPublicKey() itself.
        expect(created, JSON.stringify(created)).toMatchObject({ resolved: true, ok: true, reasons: [], type: "public-key", ownKeys: 0 });
        const nativeHasToJSON = await page.evaluate(() => typeof PublicKeyCredential.prototype.toJSON === "function");
        expect(created.hasToJSON).toBe(nativeHasToJSON);

        // What the extension sent to the server, byte for byte where it matters.
        const creates = session.mock.callsTo("CreatePasskey");
        expect(creates).toHaveLength(1);
        expect(creates[0].params[0]).toMatchObject({
            rpId: RP_ID,
            origin,
            rpName: "Passkey test site",
            userName: USER_NAME,
            userHandle: spec.user.id,
            challenge: spec.challenge,
            clientDataJson: `{"type":"webauthn.create","challenge":"${spec.challenge}","origin":"${origin}","crossOrigin":false}`,
            existingEntryUuid: null,
            excludeCredentialIds: []
        });

        // The mock stored the passkey as an entry: passkey-only, with the key kept in the entry.
        const stored = storedPasskeys();
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({ title: ENTRY_TITLE, authenticationMethods: ["passkey"] });
        expect(stored[0].passkey).toMatchObject({ rpId: RP_ID, userName: USER_NAME });
        expect(created.rawId).toBe(base64url(stored[0].passkey.credentialId));

        // Popup search lists the new entry, with the Passkey chip.
        const popup = await session.openPopup();
        await session.search(popup, "passkey test", st => (st.searchResults ?? []).some(r => r.title === ENTRY_TITLE));
        await waitFor(() => passkeyChipOn(popup, ENTRY_TITLE), { description: "the Passkey chip on the new entry" });
        await popup.close();

        // Sign in with it.
        const signIn = siteCall(page, "runGet", getSpec(created.rawId as string));
        const approval = await ConsentWindow.next(session);
        await approval.waitForText("Sign in with a passkey");
        await approval.approve();
        const signedIn = await signIn;
        expect(signedIn, JSON.stringify(signedIn)).toMatchObject({
            resolved: true,
            ok: true,
            reasons: [],
            id: created.rawId,
            type: "public-key"
        });

        const gets = session.mock.callsTo("GetPasskeyAssertion");
        expect(gets).toHaveLength(1);
        expect(gets[0].params[0]).toMatchObject({ rpId: RP_ID, origin, credentialId: created.rawId, includeUserHandle: false });

        // The order the extension used the server in: find, create, find again, then sign.
        expect(session.mock.methodsCalled().filter(m => PASSKEY_METHODS.includes(m))).toEqual([
            "FindPasskeys",
            "CreatePasskey",
            "FindPasskeys",
            "GetPasskeyAssertion"
        ]);
    });

    it("scenario 2: Cancel in the consent window rejects the page with NotAllowedError and stores nothing", async () => {
        const { page } = await openSite();
        const pending = siteCall(page, "runCreate", createSpec());

        const consent = await ConsentWindow.next(session);
        await consent.cancel();
        const result = await pending;

        expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
        expect(session.mock.callsTo("CreatePasskey")).toHaveLength(0);
        expect(storedPasskeys()).toHaveLength(0);
        await waitFor(() => consent.isClosed(), { description: "the consent window to close after Cancel" });
    });

    // The server's reply is altered after the server has done its work. Kee must refuse the reply, show the
    // error, and never release a credential to the page (SI-5, SI-19c, F-15, F-28).
    describe("WP7 mutation checks: a corrupted reply is refused and the page gets an error", () => {
        // A bad signature value or public key (Option B) shows the specific message; every other refusal the generic one.
        const SIGNATURE_CORRUPTIONS: PasskeyCorruption[] = ["signature", "publicKey"];

        async function refuseCorruptedReply(page: Page, kind: "create" | "get", corruption: PasskeyCorruption, rawId?: string) {
            session.mock.passkeys.corruptNext = corruption;
            const pending = kind === "create" ? siteCall(page, "runCreate", createSpec()) : siteCall(page, "runGet", getSpec(rawId!));
            const consent = await ConsentWindow.next(session);
            await consent.approve();
            await consent.waitForError(SIGNATURE_CORRUPTIONS.includes(corruption) ? "signature" : "generic");
            await consent.close();
            const result: SiteResult = await pending;
            expect(session.mock.passkeys.corruptNext, "the corruption was applied to the reply").toBeNull();
            return result;
        }

        it.each(["rpIdHash", "uv", "aaguid"] as const)("create: a corrupted %s is refused, the page gets NotAllowedError", async corruption => {
            const { page } = await openSite();
            const result = await refuseCorruptedReply(page, "create", corruption);
            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(result).not.toHaveProperty("rawId");
        });

        it.each(["rpIdHash", "uv", "signatureShape", "publicKey"] as const)("get: a corrupted %s is refused, the page gets NotAllowedError", async corruption => {
            const { page } = await openSite();
            const rawId = await createPasskey(page);
            const result = await refuseCorruptedReply(page, "get", corruption, rawId);
            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(result.id).toBeUndefined();
        });

        // Option B: the server returns credentialPublicKey with every assertion, and the extension verifies
        // the signature with it before the page sees the result. A bit flipped inside a well-formed
        // signature is refused: the consent window shows its error and the page gets NotAllowedError.
        it("Option B: get: a bit flipped inside a well-formed signature is refused", async () => {
            const { page } = await openSite();
            const rawId = await createPasskey(page);
            const result = await refuseCorruptedReply(page, "get", "signature", rawId);
            expect(result).toMatchObject({ resolved: false, name: "NotAllowedError" });
            expect(result.id).toBeUndefined();
        });
    });
});
