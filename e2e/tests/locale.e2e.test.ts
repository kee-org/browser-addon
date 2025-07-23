import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { expandEntry, hoverValueTooltip } from "../harness/popupDriver";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { defaultVault } from "../mock/fixtures";

// The default field names are shown in the user's language (Field.getDisplayName maps the canonical
// "Username" and "Password" to $STR("username") and $STR("password")). This file starts its own
// browser in German, which has a translation of both names in _locales/de/messages.json.
const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

describe.skipIf(!browserAvailable())("non-English locale (de)", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start({ lang: "de" });
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    it("names the default username and password fields in German", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const popup = await session.openPopup();
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await expandEntry(popup, "Personal login");

        const userTooltip = await hoverValueTooltip(popup, "alice");
        expect(userTooltip).toContain("Benutzername:");
        expect(userTooltip).not.toMatch(/\bUsername:/);

        const passwordTooltip = await hoverValueTooltip(popup, "*");
        expect(passwordTooltip).toContain("Passwort:");
        expect(passwordTooltip).not.toMatch(/\bPassword:/);
    });
});
