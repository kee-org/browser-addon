// @vitest-environment jsdom
// Automated fills never replace an identifier the page already holds with a different account's
// value. Hidden and read-only identifiers are left alone entirely. Visible ones with the same value
// are not rewritten. Values Kee wrote itself earlier on the document are still replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormUtils } from "../page/formsUtils";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { configManager } from "../common/ConfigManager";

function makeLogger() {
    return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
}

function makeFormFilling() {
    const logger = makeLogger();
    const ff = new FormFilling(
        {} as any,
        { postMessage: vi.fn() } as any,
        new FormUtils(logger),
        {} as any,
        logger,
        {} as any,
        vi.fn()
    );
    return ff as any;
}

// A visible, editable input (jsdom has no layout, so every element is given a box)
function makeInput(
    id: string,
    options: { type?: string; value?: string; hidden?: boolean; readOnly?: boolean } = {}
) {
    const el = document.createElement("input");
    el.type = options.type ?? "text";
    el.id = id;
    el.value = options.value ?? "";
    if (options.hidden) el.style.display = "none";
    if (options.readOnly) el.readOnly = true;
    document.body.appendChild(el);
    // What detection records for a field when the page loads
    (el as any).keeInitialDetectedValue = el.value;
    return el;
}

function matchedField(el: HTMLInputElement, type: string) {
    return {
        field: new Field({
            type: type === "password" ? "password" : "text",
            locators: [new Locator({ id: el.id, type })]
        }),
        DOMelement: el,
        highestScore: null
    } as any;
}

function dataField(id: string, type: string, value: string, name = "Username") {
    return new Field({
        name,
        type: type === "password" ? "password" : "text",
        value,
        locators: [new Locator({ id, type })]
    });
}

const scoreConfig = { punishWrongIDAndName: false };

// jsdom rejects the window object the fill code passes as the event view, so the view is dropped here
class JsdomUIEvent extends UIEvent {
    constructor(type: string, init?: UIEventInit) {
        super(type, { ...init, view: null });
    }
}

beforeEach(() => {
    document.body.innerHTML = "";
    vi.stubGlobal("UIEvent", JsdomUIEvent);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 100,
        bottom: 20,
        width: 100,
        height: 20,
        toJSON() {
            return {};
        }
    } as DOMRect);
    configManager.current = {
        ...(configManager.current ?? {}),
        autoFillFieldsWithExistingValue: true
    } as any;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("page-held identifiers in automated fills", () => {
    it("leaves a hidden prefilled username untouched and still fills the password", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "alice@example.com", hidden: true });
        const pw = makeInput("pw", { type: "password" });

        const otherFilled = ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("alice@example.com");
        expect(otherFilled).toEqual([]);

        const passwordFilled = ff.fillManyFormFields(
            [matchedField(pw, "password")],
            [dataField("pw", "password", "secret", "Password")],
            scoreConfig,
            true
        );
        expect(pw.value).toBe("secret");
        expect(passwordFilled).toHaveLength(1);
    });

    it("leaves a read-only prefilled username untouched", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "alice@example.com", readOnly: true });

        const filled = ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("alice@example.com");
        expect(filled).toEqual([]);
    });

    it("overwrites a visible editable prefilled field with a different value as before", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "alice@example.com" });

        const filled = ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("bob@example.com");
        expect(filled).toHaveLength(1);
    });

    it("does not rewrite a visible field whose value matches the entry username, but reports it filled", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "  Bob@Example.com " });
        const inputListener = vi.fn();
        const changeListener = vi.fn();
        user.addEventListener("input", inputListener);
        user.addEventListener("change", changeListener);

        const filled = ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("  Bob@Example.com ");
        expect(inputListener).not.toHaveBeenCalled();
        expect(changeListener).not.toHaveBeenCalled();
        expect(filled).toHaveLength(1);
        expect(filled[0].DOMelement).toBe(user);
    });

    it("overwrites a field Kee filled earlier on this document", () => {
        const ff = makeFormFilling();
        const user = makeInput("user");

        ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "alice@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("alice@example.com");

        // The page leaves the value as Kee put it there
        ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("bob@example.com");
    });

    it("overwrites a hidden prefilled username on a manual fill", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "alice@example.com", hidden: true });

        const filled = ff.fillManyFormFields(
            [matchedField(user, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            false,
            false,
            0
        );
        expect(user.value).toBe("bob@example.com");
        expect(filled).toHaveLength(1);
    });

    it("does not place the username into another text field when the username field is skipped", () => {
        const ff = makeFormFilling();
        const user = makeInput("user", { value: "alice@example.com", hidden: true });
        const search = makeInput("search");

        const filled = ff.fillManyFormFields(
            [matchedField(user, "text"), matchedField(search, "text")],
            [dataField("user", "text", "bob@example.com")],
            scoreConfig,
            true,
            false,
            0
        );
        expect(user.value).toBe("alice@example.com");
        expect(search.value).toBe("");
        expect(filled).toEqual([]);
    });
});
