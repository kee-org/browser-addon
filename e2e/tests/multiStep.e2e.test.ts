import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "puppeteer-core";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { clickButton, clickListItem, hasButton, openEntryEditor } from "../harness/popupDriver";
import { fieldValue, submitAndOpenPopup, typeInto } from "../harness/saveFlow";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import { TWO_ACCOUNT_ALICE_UUID, TWO_ACCOUNT_BOB_UUID, twoAccountVault } from "../mock/fixtures";

// Multi-step sign-in: an identifier step (the username) followed by a password step, as Google's
// sign-in does. The sign-in flow the background keeps for the tab carries the username and the entry
// chosen on the first step to the second. Each scenario runs in both DTO modes. Kee Vault 1 (v1) and
// a KeePassRPC with DTO v2 R2 (v2) use the same page logic; only the write methods differ.
const MODES: [string, string[]][] = [
    ["v1", BASE_FEATURES],
    ["v2", [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2]]
];

// The Kee icon sits as a background image on a matched field (src/page/keeFieldIcon.ts).
const FIELD_ICON_SELECTOR = "#username";

// The matched entries of the popup, the cards directly under #searchPanel (see fieldIconPopup).
const POPUP_CARDS = "#searchPanel > .v-card";

describe.skipIf(!browserAvailable())("multi-step sign-in", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.closeActionPopups();
        await session.endTest();
    });

    describe.each(MODES)("DTO %s", (mode, features) => {
        const isV2 = mode === "v2";
        const addMethod = isV2 ? "AddEntry" : "AddLogin";
        const updateMethod = isV2 ? "UpdateEntry" : "UpdateLogin";

        // The password the step-2 page should hold once Kee has filled it.
        async function waitForPassword(page: Page, value: string): Promise<void> {
            await waitFor(async () => (await fieldValue(page, "#password")) === value, {
                description: `the password field to hold "${value}"`
            });
        }

        // Clicks the step's submit button with a real click and waits for the next page to load.
        async function submitStep(page: Page): Promise<void> {
            await Promise.all([
                page.waitForNavigation({ waitUntil: "domcontentloaded" }),
                page.click("button[type=submit]")
            ]);
        }

        async function waitForPath(page: Page, path: string): Promise<void> {
            await waitFor(() => page.url().includes(path), {
                description: `the page ${path} to load`
            });
        }

        // Puts the username into the field of the identifier step and submits it.
        async function identifierStep(path: string, username: string): Promise<Page> {
            const page = await session.openLoginPage(path);
            await typeInto(page, "#username", username);
            await submitStep(page);
            return page;
        }

        // The number of matched entries listed in the field-icon popup (the action popup).
        async function popupCardTitles(): Promise<string[]> {
            return session.evalInActionPopup<string[]>(
                `Array.from(document.querySelectorAll('${POPUP_CARDS}')).map(card => (card.querySelector('span.text-truncate')?.textContent ?? '').trim())`
            );
        }

        it("carries a typed username to the password step, which fills the entry with that username", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier-plain", "bob");

            await waitForPath(identifier, "/two-step/password-plain");
            await waitForPassword(identifier, "bob-pass");
        });

        it("fills the entry for a hidden identifier that the password step keeps, and leaves the identifier as it is", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier", "bob");

            await waitForPath(identifier, "/two-step/password?user=bob");
            await waitForPassword(identifier, "bob-pass");
            expect(await fieldValue(identifier, "#hidden-user")).toBe("bob");
        });

        it("picks the entry from a hidden identifier when there is no sign-in flow (a fresh tab)", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const password = await session.openLoginPage("/two-step/password?user=bob");

            await waitForPassword(password, "bob-pass");
            expect(await fieldValue(password, "#hidden-user")).toBe("bob");
        });

        it("fills nothing on the identifier step, and lets the user pick the account with the field icon", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await session.openLoginPage("/two-step/identifier-plain");

            // Both accounts match the page, so nothing is filled. The icon marks the matched field
            // once the matches are known.
            await waitFor(
                () =>
                    identifier.$eval(
                        FIELD_ICON_SELECTOR,
                        (el: Element) => (el as HTMLElement).style.backgroundImage !== ""
                    ),
                { description: "the Kee icon on the username field" }
            );
            await quietWindow(1500);
            expect(await fieldValue(identifier, "#username")).toBe("");

            // A real click on the icon opens the popup with both matched entries.
            const box = await identifier.$eval(FIELD_ICON_SELECTOR, (el: Element) => {
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width, y: r.top + r.height / 2 };
            });
            await identifier.mouse.click(box.x - 8, box.y);
            await waitFor(async () => (await popupCardTitles()).includes("Bob"), {
                description: "Bob listed in the field-icon popup"
            });

            // Choosing Bob with a real click on the card fills the username on the page, as the card does.
            const bobCard = await waitFor(
                () =>
                    session.evalInActionPopup<{ x: number; y: number } | null>(
                        `(() => {
                            const title = Array.from(document.querySelectorAll('${POPUP_CARDS} span.text-truncate')).find(
                                e => (e.textContent ?? '').trim() === 'Bob'
                            );
                            if (!title) return null;
                            const r = title.getBoundingClientRect();
                            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                        })()`
                    ),
                { description: "Bob's card in the field-icon popup" }
            );
            await session.clickInActionPopup(bobCard);
            await waitFor(async () => (await fieldValue(identifier, "#username")) === "bob", {
                description: "the username field to be filled with bob from the chosen entry"
            });

            await submitStep(identifier);
            await waitForPath(identifier, "/two-step/password-plain");
            await waitForPassword(identifier, "bob-pass");
        });

        it("fills nothing on the password step for a username that matches no entry", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier-plain", "carol");

            await waitForPath(identifier, "/two-step/password-plain");
            await quietWindow(1500);
            expect(await fieldValue(identifier, "#password")).toBe("");
        });

        it("saves a new account typed over two steps, with the username first in the saved entry", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier-plain", "carol");
            await waitForPath(identifier, "/two-step/password-plain");
            await typeInto(identifier, "#password", "carol-pass");

            // The popup offers the save with the username from the first step in place.
            await Promise.all([
                identifier.waitForNavigation({ waitUntil: "domcontentloaded" }),
                identifier.click("button[type=submit]")
            ]);
            const popup = await session.openPopupWithSubmittedData();
            await popup.bringToFront();
            await popup.click("button.pulse-button");
            await waitFor(
                async () =>
                    (await popup.evaluate(() => document.body.innerText)).includes(
                        "Username from the previous step on"
                    ),
                { description: "the save view to say the username came from the previous step" }
            );

            if (await hasButton(popup, "Next")) {
                await clickButton(popup, "Next");
                await clickListItem(popup, "Personal");
            }
            await clickButton(popup, "Save");

            const call = await waitFor(() => session.mock.callsTo(addMethod)[0], {
                description: addMethod
            });
            if (isV2) {
                const dto = call.params[0] as any;
                expect(dto.fields.map((f: any) => f.valuePath)).toEqual(["UserName", "Password"]);
                expect(dto.fields[0].value).toBe("carol");
                expect(dto.fields[1].value).toBe("carol-pass");
                // The username was typed on step 1 and the password on step 2, so each field is written
                // with the page it came from (the stored sign-in step).
                expect(dto.fields.map((f: any) => f.page)).toEqual([1, 2]);
            } else {
                const fields = (call.params[0] as any).formFieldList as any[];
                expect(fields.map(f => f.type)).toEqual(["FFTusername", "FFTpassword"]);
                expect(fields[0].value).toBe("carol");
                expect(fields[1].value).toBe("carol-pass");
                // DTO v1 has no stored steps: the v1 writer keeps sending page -1.
                expect(fields.map(f => f.page)).toEqual([-1, -1]);
            }
        });

        it("offers to update the account when a password-only step changes its password", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier-plain", "alice");
            await waitForPath(identifier, "/two-step/password-plain");
            await waitForPassword(identifier, "alice-pass");

            await typeInto(identifier, "#password", "alice-new");
            const popup = await submitAndOpenPopup(session, identifier);
            await session.search(popup, "alice", st =>
                (st.searchResults ?? []).some((r: any) => r.title === "Alice")
            );
            await openEntryEditor(popup, "Alice");
            await clickButton(popup, "Update");

            const call = await waitFor(() => session.mock.callsTo(updateMethod)[0], {
                description: updateMethod
            });
            const [dto, oldUuid] = call.params as any[];
            expect(oldUuid).toBe(TWO_ACCOUNT_ALICE_UUID);
            if (isV2) {
                const password = dto.fields.find((f: any) => f.valuePath === "Password");
                expect(password.value).toBe("alice-new");
            } else {
                const password = dto.formFieldList.find((f: any) => f.type === "FFTpassword");
                expect(password.value).toBe("alice-new");
            }

            // Bob is untouched: no update was sent for him, and his stored password is the same.
            expect(
                session.mock.callsTo(updateMethod).some(c => c.params[1] === TWO_ACCOUNT_BOB_UUID)
            ).toBe(false);
            const bob = session.mock.databases[0].entries.find(
                e => e.uniqueID === TWO_ACCOUNT_BOB_UUID
            )!;
            expect(bob.fields.find(f => f.valuePath === "Password")!.storedValue).toBe("bob-pass");
        });

        it("lists the entry chosen on the first step first, with the continuing sign-in chip", async () => {
            await session.connectVault({ features, databases: twoAccountVault() });
            const identifier = await identifierStep("/two-step/identifier-plain", "bob");
            await waitForPath(identifier, "/two-step/password-plain");
            await waitForPassword(identifier, "bob-pass");

            await identifier.bringToFront();
            const popup = await session.openPopupInBackground();
            await waitFor(
                async () =>
                    (await popup.evaluate(() => document.body.innerText)).includes(
                        "Continuing sign-in"
                    ),
                { description: "the continuing sign-in chip in the popup" }
            );
            const first = await popup.$eval(`${POPUP_CARDS} span.text-truncate`, (el: Element) =>
                (el.textContent ?? "").trim()
            );
            expect(first).toBe("Bob");
        });
    });
});
