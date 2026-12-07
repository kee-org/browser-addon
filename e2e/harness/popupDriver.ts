import type { ElementHandle, Page } from "puppeteer-core";
import { waitFor } from "./waitFor";

// Helpers that drive the popup the way a user does: by the text on buttons, list items and field
// labels. The popup's own markup is Vuetify, so these select by visible text and never by Vue
// internals. Each helper waits for its target to appear before it acts.

// Clicks the enabled, visible <button> whose text is `label` (case-insensitive).
export async function clickButton(page: Page, label: string): Promise<void> {
    await waitFor(
        () =>
            page.evaluate((text: string) => {
                const wanted = text.toLowerCase();
                const button = Array.from(document.querySelectorAll("button")).find(
                    b =>
                        (b.textContent ?? "").trim().toLowerCase() === wanted &&
                        b.offsetParent !== null &&
                        !b.disabled
                ) as HTMLButtonElement | undefined;
                if (!button) return false;
                button.click();
                return true;
            }, label),
        { description: `the "${label}" button to be clickable` }
    );
}

// Whether an enabled, visible <button> with this text exists right now.
export async function hasButton(page: Page, label: string): Promise<boolean> {
    return page.evaluate((text: string) => {
        const wanted = text.toLowerCase();
        return Array.from(document.querySelectorAll("button")).some(
            b => (b.textContent ?? "").trim().toLowerCase() === wanted && b.offsetParent !== null && !b.disabled
        );
    }, label);
}

// Clicks the visible list item whose title text is `label` (for example a database or group in
// the save location tree).
export async function clickListItem(page: Page, label: string): Promise<void> {
    await waitFor(
        () =>
            page.evaluate((text: string) => {
                const span = Array.from(document.querySelectorAll("span")).find(
                    s => (s.textContent ?? "").trim() === text && s.offsetParent !== null
                );
                const item = span?.closest(".v-list-item") as HTMLElement | null;
                if (!item) return false;
                item.click();
                return true;
            }, label),
        { description: `the "${label}" tree item to be clickable` }
    );
}

// The input of the text field with this label.
async function inputForLabel(page: Page, label: string): Promise<ElementHandle<HTMLInputElement>> {
    const handle = await waitFor(
        async () => {
            const found = await page.evaluateHandle((text: string) => {
                const labels = Array.from(document.querySelectorAll("label"));
                const match = labels.find(l => (l.textContent ?? "").trim() === text);
                return match?.closest(".v-input")?.querySelector("input") ?? null;
            }, label);
            return found.asElement() as ElementHandle<HTMLInputElement> | null;
        },
        { description: `a text field labelled "${label}"` }
    );
    return handle;
}

// Replaces the text of the field with this label, the way a user would (select all, then type).
export async function setFieldText(page: Page, label: string, value: string): Promise<void> {
    const input = await inputForLabel(page, label);
    await input.click();
    await page.keyboard.down("Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(value);
}

// The current value of the field with this label.
export async function fieldText(page: Page, label: string): Promise<string | null> {
    const input = await inputForLabel(page, label);
    return page.evaluate((el: HTMLInputElement) => el.value, input);
}

// Marks the search result or matched entry card whose title is `title` with a data attribute, so that
// the test can act inside it with a stable selector. Returns false while the card is not shown. The
// popup re-renders its list when results arrive, so callers mark the card again on each check.
async function markCard(page: Page, title: string): Promise<boolean> {
    return page.evaluate((text: string) => {
        document.querySelectorAll("[data-kee-test-card]").forEach(e => e.removeAttribute("data-kee-test-card"));
        const titleElement = Array.from(document.querySelectorAll(".v-col.text-truncate")).find(
            e => (e.textContent ?? "").trim() === text && (e as HTMLElement).offsetParent !== null
        );
        const card = titleElement?.closest("[tabindex]");
        if (!card) return false;
        card.setAttribute("data-kee-test-card", "");
        return true;
    }, title);
}

// Expands an entry card (the arrow-right key, as a keyboard user does). The popup then asks for the
// full entry, so this waits until the card has its details (the pencil button appears).
export async function expandEntry(page: Page, title: string): Promise<void> {
    // Keys go to the focused element of the front tab, so the popup is brought to the front first.
    // The popup asks for the details only when a card is expanded and has none, so if they have not
    // arrived after a while the card is collapsed and expanded again (ArrowLeft, then ArrowRight). The
    // lookup can be slow, or its reply can be lost.
    let lastPress = 0;
    let first = true;
    await waitFor(
        async () => {
            if (!(await markCard(page, title))) return false;
            const ready = await page.evaluate(() => !!document.querySelector("[data-kee-test-card] i.mdi-pencil"));
            if (ready) return true;
            if (first || Date.now() - lastPress > 2000) {
                lastPress = Date.now();
                await page.bringToFront();
                await page.evaluate(() => (document.querySelector("[data-kee-test-card]") as HTMLElement)?.focus());
                if (!first) await page.keyboard.press("ArrowLeft");
                await page.keyboard.press("ArrowRight");
                first = false;
            }
            return false;
        },
        { description: `the details of the "${title}" entry to appear`, timeout: 20000 }
    );
}

// Expands the entry card and opens its editor with the pencil button. Opening the editor changes the
// background's save state (the popup then offers to continue saving), so tests that only read an
// entry use expandEntry instead.
export async function openEntryEditor(page: Page, title: string): Promise<void> {
    await expandEntry(page, title);
    await page.evaluate(() => {
        const pencil = document.querySelector("[data-kee-test-card] i.mdi-pencil");
        (pencil?.closest("button") as HTMLButtonElement | null)?.click();
    });
}

// Hovers the visible span whose text is `valueText` (or a run of asterisks for "*") and returns the
// tooltip that opens. The tooltip reads "<field name>: <value>", so it shows the name a user sees.
export async function hoverValueTooltip(page: Page, valueText: string): Promise<string> {
    const handle = await waitFor(
        async () => {
            const found = await page.evaluateHandle((text: string) => {
                const matches = (t: string) => (text === "*" ? /^\*+$/.test(t) : t === text);
                const spans = Array.from(document.querySelectorAll("span")) as HTMLElement[];
                return spans.find(s => s.offsetParent !== null && matches((s.textContent ?? "").trim())) ?? null;
            }, valueText);
            return found.asElement() as ElementHandle<HTMLElement> | null;
        },
        { description: `a visible span showing "${valueText}"` }
    );
    await handle.hover();
    return waitFor(
        async () => {
            const text = await page.evaluate(() => document.querySelector(".v-overlay-container")?.textContent ?? "");
            return text.includes(":") ? text : null;
        },
        { description: `a tooltip for "${valueText}"` }
    );
}

// Clicks the button named `ariaLabel` inside the input of the field with this label. Returns false
// when the field has no such button (the username and password have no remove control).
async function clickFieldButton(page: Page, label: string, ariaLabel: string): Promise<boolean> {
    return page.evaluate(
        (text: string, name: string) => {
            const labelElement = Array.from(document.querySelectorAll("label")).find(
                l => (l.textContent ?? "").trim() === text
            );
            const button = Array.from(labelElement?.closest(".v-input")?.querySelectorAll("button") ?? []).find(
                b => b.getAttribute("aria-label") === name
            ) as HTMLButtonElement | undefined;
            if (!button) return false;
            button.click();
            return true;
        },
        label,
        ariaLabel
    );
}

// Marks the field with this label for removal by clicking its remove control. The field is kept
// until the entry is saved. The remove control is the one named "Delete".
export async function deleteField(page: Page, label: string): Promise<void> {
    await waitFor(() => clickFieldButton(page, label, "Delete"), {
        description: `the remove control of the "${label}" field`
    });
}

// Undoes the removal mark on the field with this label, by clicking its "Undo" control.
export async function undoFieldRemoval(page: Page, label: string): Promise<void> {
    await waitFor(() => clickFieldButton(page, label, "Undo"), {
        description: `the undo control of the "${label}" field`
    });
}

// Whether the field with this label has a remove control right now.
export async function hasRemoveControl(page: Page, label: string): Promise<boolean> {
    return page.evaluate((text: string) => {
        const labelElement = Array.from(document.querySelectorAll("label")).find(
            l => (l.textContent ?? "").trim() === text
        );
        return !!labelElement?.closest(".v-input")?.querySelector('button[aria-label="Delete"]');
    }, label);
}

// Whether the field with this label is marked for removal: its input is disabled and the field
// shows the "will be removed" message.
export async function isFieldMarkedForRemoval(page: Page, label: string): Promise<boolean> {
    return page.evaluate((text: string) => {
        const labelElement = Array.from(document.querySelectorAll("label")).find(
            l => (l.textContent ?? "").trim() === text
        );
        const root = labelElement?.closest(".v-input");
        const input = root?.querySelector("input") as HTMLInputElement | null;
        return !!input?.disabled && !!root?.textContent?.includes("Will be removed when you save");
    }, label);
}

// Whether the popup shows a field with this label (a text field or a select).
export async function hasFieldLabel(page: Page, label: string): Promise<boolean> {
    return page.evaluate(
        (text: string) =>
            Array.from(document.querySelectorAll("label")).some(
                l => (l.textContent ?? "").trim() === text && l.offsetParent !== null
            ),
        label
    );
}

// Opens the Vuetify select with this label and picks the option with this title. The select is
// opened with a real mouse click on its field, as a user does, and the option is clicked in the
// menu that opens.
export async function chooseSelectOption(page: Page, label: string, option: string): Promise<void> {
    const field = await waitFor(
        async () => {
            const handle = await page.evaluateHandle((text: string) => {
                const match = Array.from(document.querySelectorAll("label")).find(
                    l => (l.textContent ?? "").trim() === text && l.offsetParent !== null
                );
                return match?.closest(".v-input")?.querySelector(".v-field") ?? null;
            }, label);
            return handle.asElement() as ElementHandle<HTMLElement> | null;
        },
        { description: `the select labelled "${label}"` }
    );
    await field.click();
    // The menu item's title is a div in Vuetify's select menu, so it is found by its text, not a span.
    await waitFor(
        () =>
            page.evaluate((text: string) => {
                const item = Array.from(document.querySelectorAll(".v-list-item")).find(
                    i => (i.textContent ?? "").trim() === text && (i as HTMLElement).offsetParent !== null
                ) as HTMLElement | undefined;
                if (!item) return false;
                item.click();
                return true;
            }, option),
        { description: `the "${option}" option of the "${label}" select` }
    );
}

// The current value text of the select with this label (what the field shows).
export async function selectFieldText(page: Page, label: string): Promise<string> {
    return page.evaluate((text: string) => {
        const match = Array.from(document.querySelectorAll("label")).find(
            l => (l.textContent ?? "").trim() === text && l.offsetParent !== null
        );
        const field = match?.closest(".v-input")?.querySelector(".v-field");
        return (field?.querySelector(".v-select__selection, .v-field__input")?.textContent ?? "").trim();
    }, label);
}
