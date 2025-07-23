import type { Page } from "puppeteer-core";
import type { E2ESession } from "./session";
import { clickButton, clickListItem, hasButton } from "./popupDriver";

// Helpers for the save and update flows: fill a login page the way a user does, submit it, then
// save or update from the popup. They are shared by the write scenarios.

// Replaces the text of a page field the way a user would (select all, then type). A field that
// autofill already filled is cleared first.
export async function typeInto(page: Page, selector: string, value: string): Promise<void> {
    await page.click(selector);
    await page.keyboard.down("Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    await page.type(selector, value);
}

export async function fieldValue(page: Page, selector: string): Promise<string> {
    return page.$eval(selector, el => (el as HTMLInputElement).value);
}

// Submits the form on `page`, then saves what was submitted as a new entry from the popup, into the
// database named `database` in the save location tree. The popup takes the submitted data when it
// connects, so it opens after the submit, in the background (see E2ESession.openPopupWithSubmittedData).
export async function submitAndSaveNew(session: E2ESession, page: Page, database: string): Promise<void> {
    await submitLoginForm(page);
    const popup = await session.openPopupWithSubmittedData();
    await popup.bringToFront();
    await popup.click("button.pulse-button");
    // Once a save has been made, the popup remembers the group and saves straight away ("Save")
    // instead of asking where (the "Next" step). The test asserts the database the entry went to.
    if (await hasButton(popup, "Next")) {
        await clickButton(popup, "Next");
        await clickListItem(popup, database);
    }
    await clickButton(popup, "Save");
}

// Submits the form on `page` and opens the popup with the submitted data, ready to update an entry.
export async function submitAndOpenPopup(session: E2ESession, page: Page): Promise<Page> {
    await submitLoginForm(page);
    const popup = await session.openPopupWithSubmittedData();
    await popup.bringToFront();
    return popup;
}

async function submitLoginForm(page: Page): Promise<void> {
    // The form must be submitted from the foreground tab, so the popup reads its submitted data.
    await page.bringToFront();
    await page.click("button[type=submit]");
}
