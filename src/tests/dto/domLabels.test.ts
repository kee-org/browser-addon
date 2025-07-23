// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Field, collectLabelTexts } from "../../common/model/Field";
import { Locator } from "../../common/model/Locator";

// formFilling imports the ConfigManager singleton, which subscribes to chrome.storage at load time.
// Only the subscription is needed here, so stub it before the import below is evaluated.
vi.hoisted(() => {
    Object.assign(globalThis.chrome, {
        storage: { onChanged: { addListener: () => undefined }, local: {} }
    });
});
const { FormFilling } = await import("../../page/formFilling");
const { MatchedField } = await import("../../page/MatchedField");

// T2.2: aria-describedby text is returned separately and never stored as a label.
// jsdom does not implement innerText, so the test sets it on each element.
const withText = (el: HTMLElement, text: string) => {
    Object.defineProperty(el, "innerText", { value: text, configurable: true });
    return el;
};

function buildPasswordField(opts: { label?: string; description?: string }) {
    document.body.innerHTML = "";
    if (opts.label) {
        const label = document.createElement("label");
        label.htmlFor = "pw";
        withText(label, opts.label);
        document.body.appendChild(label);
    }
    if (opts.description) {
        const help = withText(document.createElement("div"), opts.description);
        help.id = "pw-help";
        document.body.appendChild(help);
    }
    const input = document.createElement("input");
    input.id = "pw";
    input.name = "password";
    input.type = "password";
    if (opts.description) input.setAttribute("aria-describedby", "pw-help");
    document.body.appendChild(input);
    return input;
}

describe("T2.2: collectLabelTexts keeps description text out of labels", () => {
    it("returns labels and descriptions as separate lists", () => {
        const input = buildPasswordField({ label: "Password", description: "Must be at least 8 characters" });
        const texts = collectLabelTexts(input);
        expect(texts.labels).toEqual(["Password"]);
        expect(texts.descriptions).toEqual(["Must be at least 8 characters"]);
    });

    it("returns no labels when there is only a description", () => {
        const input = buildPasswordField({ description: "Must be at least 8 characters" });
        const texts = collectLabelTexts(input);
        expect(texts.labels).toBeUndefined();
        expect(texts.descriptions).toEqual(["Must be at least 8 characters"]);
    });

    it("Field.fromDOM stores only the label text and keeps the name as before", () => {
        const input = buildPasswordField({ label: "Password", description: "Must be at least 8 characters" });
        const field = Field.fromDOM(input, "password", "");
        expect(field.locators[0].labels).toEqual(["Password"]);
        expect(field.name).toBe("Password");
    });

    it("Field.fromDOM falls back to the description for the display name when there is no label, as before", () => {
        const input = buildPasswordField({ description: "Must be at least 8 characters" });
        const field = Field.fromDOM(input, "password", "");
        expect(field.name).toBe("Must be at least 8 characters");
        expect(field.locators[0].labels).toBeUndefined();
    });

    it("Field.fromDOM uses the element name when there is no label or description", () => {
        const input = buildPasswordField({});
        const field = Field.fromDOM(input, "password", "");
        expect(field.name).toBe("password");
        expect(field.locators[0].labels).toBeUndefined();
    });
});

describe("T2.2: query score in calculateFieldMatchScore", () => {
    // Called without an instance: the method only touches this.formUtils when visibility is unknown,
    // and the tests always pass isVisible.
    const score = (formEl: HTMLInputElement, dataLocator: Locator) => {
        const matched = new MatchedField();
        matched.DOMelement = formEl;
        matched.field = new Field({
            name: "x",
            uuid: "f",
            type: "password",
            value: "",
            locators: [new Locator({ id: "", name: "", type: "password" })]
        });
        const dataField = new Field({
            name: "x",
            uuid: "d",
            type: "password",
            value: "",
            locators: [dataLocator]
        });
        const calc = (FormFilling.prototype as any).calculateFieldMatchScore;
        return calc.call({}, matched, dataField, 0, { punishWrongIDAndName: false }, true) as number;
    };

    it("adds 60 when the stored query matches the element", () => {
        const input = buildPasswordField({});
        input.setAttribute("data-testid", "pw");
        const base = score(input, new Locator({ id: "", name: "", type: "password" }));
        const withQuery = score(input, new Locator({ id: "", name: "", type: "password", query: "input[data-testid='pw']" }));
        expect(withQuery - base).toBe(60);
    });

    it("adds nothing when the stored query does not match the element", () => {
        const input = buildPasswordField({});
        const base = score(input, new Locator({ id: "", name: "", type: "password" }));
        const withQuery = score(input, new Locator({ id: "", name: "", type: "password", query: "#other" }));
        expect(withQuery).toBe(base);
    });

    it("ignores an invalid selector without throwing", () => {
        const input = buildPasswordField({});
        const base = score(input, new Locator({ id: "", name: "", type: "password" }));
        let result: number;
        expect(() => {
            result = score(input, new Locator({ id: "", name: "", type: "password", query: "input[[" }));
        }).not.toThrow();
        expect(result).toBe(base);
    });
});
