import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import {
    LATE_ICON,
    LATE_ICON_REF,
    MISSING_ICON_REF,
    STANDARD_ICON_5,
    iconVault
} from "../mock/fixtures";
import { expandEntry } from "../harness/popupDriver";

// Icons in DTO v2 are references (KPRPC_FEATURE_ICON_REFERENCES is offered by the client, see
// src/background/IconCache.ts). The popup's icon for an entry is the resolved base64 of the reference.
// The popup's list is read at connect; a full entry (its fullDetails) is read when the card is
// expanded, which is where a reference can miss the cache and cause one AllIcons call.

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

describe.skipIf(!browserAvailable())("icons, DTO v2 references", () => {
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

    // The icon base64 the popup holds for an entry's search result (or "" when unresolved).
    async function searchIcon(popup: any, title: string): Promise<string> {
        const state = await session.popupState(popup);
        const result = (state?.searchResults ?? []).find((r: any) => r.title === title);
        return result?.icon?.iconImageData ?? "";
    }

    it("resolves a standard icon index to the icon bundled with the add-on", async () => {
        await session.connectVault({ features: V2, databases: iconVault() });
        const popup = await session.openPopup();
        const state = await session.search(popup, "standard", st =>
            (st.searchResults ?? []).some(r => r.title === "Standard icon login")
        );
        const entry = state.searchResults.find(r => r.title === "Standard icon login");
        // The bundled 64x64 PNG wins over the server's copy of the same standard icon.
        expect(entry.icon.iconImageData).not.toBe(STANDARD_ICON_5);
        expect(entry.icon.iconImageData.startsWith("iVBORw0KGgo")).toBe(true);
        expect(entry.icon.index).toBe("5");
        // Standard icons are never fetched with AllIcons.
        expect(session.mock.callsTo("AllIcons")).toHaveLength(0);
    });

    it("leaves an unresolved reference empty, without an error, and asks AllIcons once for the database", async () => {
        await session.connectVault({ features: V2, databases: iconVault() });
        const popup = await session.openPopup();
        await session.search(popup, "missing", st => (st.searchResults ?? []).some(r => r.title === "Missing icon login"));
        expect(await searchIcon(popup, "Missing icon login")).toBe("");

        await expandEntry(popup, "Missing icon login");
        // Expanding asks for the full entry. Its reference misses the cache, so the database's
        // collection is fetched once. The reference is still missing, so the icon stays empty.
        await waitFor(
            async () => (await session.popupState(popup))?.searchResults?.some(
                (r: any) => r.title === "Missing icon login" && r.fullDetails
            ),
            { description: "the full entry for the missing icon login" }
        );
        const allIcons = session.mock.callsTo("AllIcons");
        expect(allIcons).toHaveLength(1);
        expect(allIcons[0].params).toEqual(["personal.kdbx"]);
        const full = (await session.popupState(popup))!.searchResults!.find((r: any) => r.title === "Missing icon login");
        expect(full.fullDetails.icon.iconImageData).toBe("");
    });

    it("leaves an unresolved reference empty when AllIcons answers null (the database has closed)", async () => {
        await session.connectVault({ features: V2, databases: iconVault() });
        session.mock.databases[0].iconCollectionOpen = false;
        const popup = await session.openPopup();
        await session.search(popup, "missing", st => (st.searchResults ?? []).some(r => r.title === "Missing icon login"));
        await expandEntry(popup, "Missing icon login");
        await waitFor(async () => (await session.popupState(popup))?.searchResults?.some(
            (r: any) => r.title === "Missing icon login" && r.fullDetails
        ), { description: "the full entry" });
        expect(session.mock.callsTo("AllIcons")).toHaveLength(1);
        const full = (await session.popupState(popup))!.searchResults!.find((r: any) => r.title === "Missing icon login");
        expect(full.fullDetails.icon.iconImageData).toBe("");
    });

    it("resolves a reference that was added after the list was read, with one AllIcons call", async () => {
        await session.connectVault({ features: V2, databases: iconVault() });
        // The icon is added to the database after the popup read its list, so the list has no icon.
        session.mock.databases[0].customIcons.push({ refId: LATE_ICON_REF, base64: LATE_ICON });
        const popup = await session.openPopup();
        await session.search(popup, "late", st => (st.searchResults ?? []).some(r => r.title === "Late icon login"));
        expect(await searchIcon(popup, "Late icon login")).toBe("");
        expect(session.mock.callsTo("AllIcons")).toHaveLength(0);

        await expandEntry(popup, "Late icon login");
        await waitFor(async () => (await session.popupState(popup))?.searchResults?.some(
            (r: any) => r.title === "Late icon login" && r.fullDetails?.icon?.iconImageData === LATE_ICON
        ), { description: "the late icon to resolve in the full entry" });
        const allIcons = session.mock.callsTo("AllIcons");
        expect(allIcons).toHaveLength(1);
        expect(allIcons[0].params).toEqual(["personal.kdbx"]);
    });
});
