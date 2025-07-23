import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ElementHandle, Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES } from "../mock/keeVaultMock";
import { KEE_VAULT_DB_ICON, KEE_VAULT_ENTRY_ICON, keeVaultVault } from "../mock/fixtures";

// Kee Vault (and KeePassRPC without DTO v2) uses the legacy v1 methods and legacy field names
// ("KeePass username", "KeePass password"), which Kee maps to Username and Password on read.
const V1 = [...BASE_FEATURES];
const V2_METHODS = ["AllDatabasesAndIcons", "AllDatabases", "FindEntries", "AddEntry", "UpdateEntry", "AllIcons"];

// Hovers the first visible span whose text matches, and waits for a tooltip containing the
// expected field name followed by a colon.
async function expectTooltipNames(popup: Page, valueText: string, fieldName: string): Promise<void> {
    const handle = await popup.evaluateHandle((text: string) => {
        const spans = Array.from(document.querySelectorAll("span"));
        const match = (s: HTMLElement) => {
            const t = (s.textContent ?? "").trim();
            return text === "*" ? /^\*+$/.test(t) : t === text;
        };
        return spans.find(match) ?? null;
    }, valueText);
    const element = handle.asElement() as ElementHandle<HTMLElement> | null;
    if (!element) throw new Error(`no popup element shows "${valueText}"`);
    await element.hover();
    const tooltip = await waitFor(
        async () => {
            const text = await popup.evaluate(() => document.querySelector(".v-overlay-container")?.textContent ?? "");
            return text.includes(`${fieldName}:`) ? text : null;
        },
        { description: `a tooltip containing "${fieldName}:"` }
    );
    expect(tooltip).toContain(`${fieldName}:`);
    expect(tooltip).not.toMatch(/KeePass (username|password)/i);
}

// Kee Vault 1 still uses DTO v1. Event sessions don't need DTO_V2_R2
// (FeatureFlags.requiredEventSession) during the Kee Vault 2 rollout. Remove with that list.
describe("read path, DTO v1 (Kee Vault event session)", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    async function fieldValue(page: Page, selector: string): Promise<string> {
        return page.$eval(selector, el => (el as HTMLInputElement).value);
    }

    it("autofills a legacy entry from FindLogins and uses no v2 methods", async () => {
        await session.connectVault({ features: V1, databases: keeVaultVault() });
        const login = await session.openLoginPage("/login");

        await waitFor(async () => (await fieldValue(login, "#password")) === "v4ult-pass", {
            description: "the password to be autofilled from the legacy entry"
        });
        expect(await fieldValue(login, "#username")).toBe("erin@example.com");

        const methods = session.mock.methodsCalled();
        expect(methods).toContain("FindLogins");
        for (const method of V2_METHODS) expect(methods).not.toContain(method);
    });

    it("shows the legacy username and password as Username and Password in the popup", async () => {
        await session.connectVault({ features: V1, databases: keeVaultVault() });
        const popup = await session.openPopup();
        const state = await session.search(popup, "vault");

        const entry = state.searchResults.find(r => r.title === "Vault login");
        expect(entry, "Vault login is in the results").toBeDefined();
        // v1 entries never carry expiryTime.
        expect(entry.expiryTime).toBeUndefined();
        expect(entry.icon.iconImageData).toBe(KEE_VAULT_ENTRY_ICON);
        expect(state.KeePassDatabases[0].icon.iconImageData).toBe(KEE_VAULT_DB_ICON);

        // Expand the result with the keyboard (ArrowRight on the focused card). That asks the
        // background for the full entry with findMatches, which the popup shows as fields.
        await popup.$eval("#searchPanel > .v-card", el => (el as HTMLElement).focus());
        await popup.keyboard.press("ArrowRight");

        const withFields = await waitFor(
            async () => {
                const s = await session.popupState(popup);
                const full = s?.searchResults?.find((r: any) => r.title === "Vault login")?.fullDetails;
                return full?.fields?.length ? full : null;
            },
            { description: "the full details of the legacy entry" }
        );
        const names = withFields.fields.map((f: any) => f.name);
        expect(names).toContain("Username");
        expect(names).toContain("Password");
        expect(names.join(" ")).not.toMatch(/KeePass (username|password)/);

        // The popup shows a field name only in the value tooltip ("Username: <value>"), so hover
        // the value to open it. The English text is the translated name.
        await expectTooltipNames(popup, "erin@example.com", "Username");
        await expectTooltipNames(popup, "*", "Password");
    });
});
