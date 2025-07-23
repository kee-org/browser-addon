// @vitest-environment jsdom
// Field hint forms: a password-less form is kept when an entry for the page's URL knows one of its
// fields by id or name. Only those fields are filled, and the form is not auto-submitted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormUtils } from "../page/formsUtils";
import { formFieldsMatchingHints, locatorMatches } from "../page/fieldHints";
import { MatchedField } from "../page/MatchedField";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { configManager } from "../common/ConfigManager";

function makeLogger() {
    return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
}

function field(id: string, name = "", value = "", type = "text") {
    return new Field({
        name: "f",
        type: type as any,
        value,
        locators: [new Locator({ id, name, type })]
    });
}

function matched(id: string, name = "") {
    const el = document.createElement("input");
    el.type = "text";
    if (id) el.id = id;
    if (name) el.name = name;
    document.body.appendChild(el);
    return { field: field(id, name), DOMelement: el, highestScore: null } as MatchedField;
}

describe("field hint helpers", () => {
    it("selects form fields whose id or name is in the hint set", () => {
        const fields = [matched("customerNo"), matched("", "cust"), matched("other"), matched("")];
        const hits = formFieldsMatchingHints(fields, new Set(["customerNo", "cust"]));
        expect(hits.map(h => h.DOMelement)).toEqual([fields[0].DOMelement, fields[1].DOMelement]);
    });

    it("ignores empty ids and names when matching hints", () => {
        const fields = [matched(""), matched("")];
        expect(formFieldsMatchingHints(fields, new Set([""]))).toEqual([]);
    });

    it("matches a form field and a data field on a shared non-empty id or name", () => {
        expect(locatorMatches(field("a", "x"), field("a", "other"))).toBe(true);
        expect(locatorMatches(field("b", "x"), field("other", "x"))).toBe(true);
        expect(locatorMatches(field("", ""), field("", ""))).toBe(false);
    });

    it("compares ids and names exactly and case-sensitively", () => {
        expect(locatorMatches(field("CustomerNo"), field("customerno"))).toBe(false);
        expect(locatorMatches(field("a"), field("b"))).toBe(false);
    });
});

describe("FormFilling with field hints", () => {
    let store: any;
    let matchFinder: ReturnType<typeof vi.fn<(uri: string) => void>>;
    let ff: FormFilling;

    beforeEach(() => {
        document.body.innerHTML = "";
        window.history.replaceState(null, "", "/account/");
        vi.spyOn(configManager, "siteConfigFor").mockReturnValue({} as any);
        vi.spyOn(configManager, "isFormInteresting").mockReturnValue(null as any);
        store = { state: { KeePassDatabases: [{ fileName: "db.kdbx", sessionFeatures: [] }] } };
        matchFinder = vi.fn((_uri: string) => undefined);
        const logger = makeLogger();
        ff = new FormFilling(
            store,
            { postMessage: vi.fn() } as any,
            new FormUtils(logger),
            { addSubmitHandler: vi.fn(), removeAllSubmitHandlers: vi.fn() } as any,
            logger,
            {} as any,
            matchFinder
        );
        ff.fieldHintsFinder = vi.fn((_uri: string) => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const pageUrl = () => new URL(window.document.URL).href;

    function passwordlessForm() {
        document.body.innerHTML = '<form><input type="text" id="customerNo"></form>';
    }

    it("asks for field hints once when a password-less form with an id would be skipped", () => {
        passwordlessForm();
        ff.findMatchesInThisFrame();
        expect(ff.fieldHintsFinder).toHaveBeenCalledTimes(1);
        expect(ff.fieldHintsFinder).toHaveBeenCalledWith(pageUrl());
        expect(matchFinder).not.toHaveBeenCalled();
    });

    it("rescans with the hints and does not ask again", () => {
        passwordlessForm();
        ff.findMatchesInThisFrame();
        ff.fieldHintsResultHandler({ uri: pageUrl(), names: ["customerNo"] });
        expect(matchFinder).toHaveBeenCalledTimes(1);
        expect(matchFinder).toHaveBeenCalledWith(pageUrl());
        expect(ff.fieldHintsFinder).toHaveBeenCalledTimes(1);

        ff.findMatchesInThisFrame();
        expect(ff.fieldHintsFinder).toHaveBeenCalledTimes(1);
        expect(matchFinder).toHaveBeenCalledTimes(2);
    });

    it("keeps the form only when the hints name one of its fields", () => {
        passwordlessForm();
        ff.findMatchesInThisFrame();
        ff.fieldHintsResultHandler({ uri: pageUrl(), names: ["somethingElse"] });
        expect(matchFinder).not.toHaveBeenCalled();
        expect(ff.fieldHintsFinder).toHaveBeenCalledTimes(1);
    });

    it("ignores an answer for a different URL", () => {
        passwordlessForm();
        ff.findMatchesInThisFrame();
        ff.fieldHintsResultHandler({ uri: "https://elsewhere.example/", names: ["customerNo"] });
        expect(matchFinder).not.toHaveBeenCalled();
    });

    it("makes no request while no database is open", () => {
        store.state.KeePassDatabases = [];
        passwordlessForm();
        ff.findMatchesInThisFrame();
        expect(ff.fieldHintsFinder).not.toHaveBeenCalled();
        expect(matchFinder).not.toHaveBeenCalled();
    });

    it("asks again after the hints are reset", () => {
        passwordlessForm();
        ff.findMatchesInThisFrame();
        ff.resetFieldHints();
        ff.findMatchesInThisFrame();
        expect(ff.fieldHintsFinder).toHaveBeenCalledTimes(2);
    });

    it("fills only the fields that share an id or name with the entry field", () => {
        document.body.innerHTML =
            '<form><input type="text" id="customerNo"><input type="text" id="other"></form>';
        const inputs = Array.from(document.querySelectorAll("input")) as HTMLInputElement[];
        const formFields = [
            { field: field("customerNo"), DOMelement: inputs[0], highestScore: null },
            { field: field("other"), DOMelement: inputs[1], highestScore: null }
        ] as MatchedField[];
        const dataFields = [field("user", "", "someone"), field("customerNo", "", "12345")];
        // jsdom rejects the window the real single-field writer passes to its events, so the writer
        // is replaced here. The test is about which value goes into which field.
        vi.spyOn(ff as any, "fillASingleField").mockImplementation((el: any, _type: any, value: string) => {
            el.value = value;
        });
        (ff as any).fillManyFormFields(
            formFields,
            dataFields,
            -1,
            { punishWrongIDAndName: false },
            false,
            true
        );
        expect(inputs[0].value).toBe("12345");
        expect(inputs[1].value).toBe("");
    });

    it("does not change the fill of ordinary forms", () => {
        document.body.innerHTML = '<form><input type="text" id="other"></form>';
        const input = document.querySelector("input") as HTMLInputElement;
        vi.spyOn(ff as any, "fillASingleField").mockImplementation((el: any, _type: any, value: string) => {
            el.value = value;
        });
        const formFields = [{ field: field("other"), DOMelement: input, highestScore: null }] as MatchedField[];
        (ff as any).fillManyFormFields(
            formFields,
            [field("user", "", "someone")],
            -1,
            { punishWrongIDAndName: false },
            false
        );
        expect(input.value).toBe("someone");
    });
});
