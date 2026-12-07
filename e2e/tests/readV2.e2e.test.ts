import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import {
    NEWS_INLINE_ICON,
    PERSONAL_CUSTOM_ICON,
    PERSONAL_DB_ICON,
    PERSONAL_EXPIRY,
    defaultVault,
    loginVault
} from "../mock/fixtures";
import { defaultLoginFields, type WireBehaviour } from "../mock/vaultModel";
import { expandEntry } from "../harness/popupDriver";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The fill and submit outcome for each behaviour, as in src/page/formFilling.ts and
// src/common/model/Entry.ts (fromKPRPCEntryDTO2). Default follows the global options, which are
// autoFillForms on and autoSubmitForms off.
const BEHAVIOUR_MATRIX: { behaviour: WireBehaviour; fill: boolean; submit: boolean }[] = [
    { behaviour: "Default", fill: true, submit: false },
    { behaviour: "AlwaysAutoFill", fill: true, submit: false },
    { behaviour: "NeverAutoFillNeverAutoSubmit", fill: false, submit: false },
    { behaviour: "NeverAutoSubmit", fill: true, submit: false },
    { behaviour: "AlwaysAutoFillNeverAutoSubmit", fill: true, submit: false },
    { behaviour: "AlwaysAutoFillAlwaysAutoSubmit", fill: true, submit: true }
];

async function fieldValue(page: Page, selector: string): Promise<string> {
    return page.$eval(selector, el => (el as HTMLInputElement).value);
}

describe.skipIf(!browserAvailable())("read path, DTO v2", () => {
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

    it("autofills the username and password of a matching entry from FindEntries", async () => {
        await session.connectVault({ features: V2 });
        const login = await session.openLoginPage("/login");

        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "the password field to be autofilled"
        });
        expect(await fieldValue(login, "#username")).toBe("alice");

        const find = session.mock.callsTo("FindEntries")[0];
        expect(JSON.stringify(find.params)).toContain("login.example.com");
    });

    it.each(BEHAVIOUR_MATRIX)(
        "behaviour $behaviour: fill=$fill, submit=$submit",
        async ({ behaviour, fill, submit }) => {
            await session.connectVault({ features: V2, databases: loginVault(behaviour) });
            const login = await session.openLoginPage("/login");
            await waitFor(() => session.mock.callsTo("FindEntries").length > 0, {
                description: "the login page to query FindEntries"
            });

            if (submit) {
                // The entry auto-submits, so the page navigates. The filled values are then in the query string.
                const submitted = await waitFor(
                    () => {
                        const url = new URL(login.url());
                        return url.pathname === "/submitted" ? url : null;
                    },
                    { description: "the form to be submitted" }
                );
                expect(submitted.searchParams.get("user")).toBe("alice");
                expect(submitted.searchParams.get("pass")).toBe("personal-pass");
                return;
            }

            if (fill) {
                await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
                    description: "the password to be filled"
                });
                expect(await fieldValue(login, "#username")).toBe("alice");
            } else {
                // The entry was answered, so a fill would have happened within moments.
                await quietWindow(1500);
                expect(await fieldValue(login, "#password")).toBe("");
                expect(await fieldValue(login, "#username")).toBe("");
            }

            // Without auto-submit the page must stay where it is.
            await quietWindow(1500);
            expect(login.url()).toContain("/login");
        }
    );

    it("fills only the password on a password-only form", async () => {
        await session.connectVault({ features: V2 });
        const page = await session.openLoginPage("/password-only");

        await waitFor(async () => (await fieldValue(page, "#password")) === "personal-pass", {
            description: "the password-only form to be filled"
        });
    });

    it("fills a username whose only hint is its label and autocomplete attribute", async () => {
        await session.connectVault({ features: V2 });
        const page = await session.openLoginPage("/label-only");

        await waitFor(async () => (await fieldValue(page, "input[autocomplete=username]")) === "alice", {
            description: "the labelled username field to be filled"
        });
        await waitFor(async () => (await fieldValue(page, "input[name=pass]")) === "personal-pass", {
            description: "the password field to be filled"
        });
    });

    it("keeps expiryTime, and the icons, in the popup's search results", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const popup = await session.openPopup();
        const state = await session.search(popup, "login", st =>
            (st.searchResults ?? []).some(r => r.title === "Work login")
        );

        const personal = state.searchResults.find(r => r.title === "Personal login");
        expect(personal, "Personal login is in the results").toBeDefined();
        expect(personal.expiryTime).toBe(PERSONAL_EXPIRY);
        // refId resolved through the database's custom icon collection.
        expect(personal.icon.iconImageData).toBe(PERSONAL_CUSTOM_ICON);

        const work = state.searchResults.find(r => r.title === "Work login");
        expect(work, "Work login is in the results").toBeDefined();
        expect(work.expiryTime).toBeUndefined();

        // A database icon, and an entry icon sent inline as base64.
        const personalDb = state.KeePassDatabases.find(d => d.fileName === "personal.kdbx");
        expect(personalDb.icon.iconImageData).toBe(PERSONAL_DB_ICON);
        const news = await session.search(popup, "news", st =>
            (st.searchResults ?? []).some(r => r.title === "News site")
        );
        expect(news.searchResults.find(r => r.title === "News site").icon.iconImageData).toBe(
            NEWS_INLINE_ICON
        );
    });

    it("refreshes the popup's databases after a KeePass signal", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const popup = await session.openPopup();
        await session.search(popup, "login");

        session.mock.databases[1].entries.push({
            uniqueID: "ZnJlc2gtZW50cnktMDAx",
            title: "Fresh login",
            urls: ["https://fresh.example.net/"],
            fields: defaultLoginFields("carol", "fresh-pass"),
            behaviour: "Default",
            dbFileName: "work.kdbx"
        });
        await session.signal(4);

        await waitFor(
            async () => {
                const state = await session.popupState(popup);
                return state?.KeePassDatabases.some(d =>
                    d.root?.entrySummaries?.some((e: any) => e.title === "Fresh login")
                );
            },
            { description: "the new entry in the popup's database state" }
        );
    });

    it("keeps the popup's search and an expanded result, showing its new details, after a refresh", async () => {
        await session.connectVault({ features: V2, databases: defaultVault() });
        const popup = await session.openPopup();
        await session.search(popup, "login", st =>
            (st.searchResults ?? []).some(r => r.title === "Personal login")
        );
        await expandEntry(popup, "Personal login");

        // The card of the "Personal login" result: its text, and whether its details are open.
        const personalCard = () =>
            popup.evaluate(() => {
                const title = Array.from(document.querySelectorAll(".v-col.text-truncate")).find(
                    e => (e.textContent ?? "").trim() === "Personal login" && (e as HTMLElement).offsetParent !== null
                );
                const card = title?.closest("[tabindex]");
                return { text: card?.textContent ?? "", expanded: !!card?.querySelector("i.mdi-pencil") };
            });
        expect((await personalCard()).text).toContain("alice");

        const personal = session.mock.databases[0].entries.find(e => e.title === "Personal login");
        personal.fields = defaultLoginFields("carol", "carol-pass");
        await session.signal(4);

        await waitFor(
            async () => {
                const card = await personalCard();
                return card.expanded && card.text.includes("carol");
            },
            { description: "the expanded card to show the refreshed username" }
        );

        const state = await session.popupState(popup);
        expect(state.currentSearchTerm).toBe("login");
        expect(await popup.$eval("#searchBox", el => (el as HTMLInputElement).value)).toBe("login");
        expect(state.searchResults.some(r => r.title === "Personal login")).toBe(true);
        expect(state.searchResults.some(r => r.title === "Work login")).toBe(true);
    });
});
