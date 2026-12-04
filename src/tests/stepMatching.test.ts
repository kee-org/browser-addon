// @vitest-environment jsdom
// Step-aware matching and filling: a multi-step entry is matched on its best step (or on the whole
// entry) and only that step's fields are filled. Single-step entries are scored as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormSaving } from "../page/formSaving";
import { FormUtils } from "../page/formsUtils";
import { MatchResult } from "../page/MatchResult";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { Entry } from "../common/model/Entry";
import { Database } from "../common/model/Database";
import { configManager } from "../common/ConfigManager";

const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
} as any;

// jsdom rejects the window object the fill code passes as the event view, so the view is dropped here
class JsdomUIEvent extends UIEvent {
    constructor(type: string, init?: UIEventInit) {
        super(type, { ...init, view: null });
    }
}

let port: { postMessage: ReturnType<typeof vi.fn> };
let formUtils: FormUtils;
let saving: FormSaving;

function makeFormFilling(): any {
    const config = {
        autoFillForms: true,
        autoFillFormsWithMultipleMatches: false,
        autoSubmitForms: false,
        autoSubmitMatchedForms: false,
        manualSubmitOverrideProhibited: false
    } as any;
    const store = {
        state: { KeePassDatabases: [{ fileName: "db.kdbx", sessionFeatures: [] }] }
    } as any;
    return new FormFilling(store, port as any, formUtils, saving, logger, config, vi.fn()) as any;
}

function field(id: string, type: "text" | "password", value: string, step?: number): Field {
    return new Field({
        name: id,
        type,
        value,
        step,
        locators: [new Locator({ id, name: id, type })]
    });
}

function entryWith(uuid: string, fields: Field[]): Entry {
    return new Entry({
        uuid,
        title: uuid,
        database: new Database({ fileName: "db.kdbx" }),
        fields
    });
}

// A three-step entry: customer (step 1), memorable (step 2), password (step 3)
function threeStepEntry(): Entry {
    return entryWith("bank", [
        field("customer", "text", "C-1", 1),
        field("memorable", "text", "M-2", 2),
        field("password", "password", "P-3", 3)
    ]);
}

// Builds the form scan the way the real find pass does, and sets up the match result for it
function setUpForm(ff: any, form: HTMLFormElement) {
    const scan = formUtils.getFormFields(form, false, 50);
    const result = new MatchResult();
    result.forms = [form];
    result.passwordFieldsArray = [scan.pwFields];
    result.otherFieldsArray = [scan.otherFields];
    result.usernameIndexArray = [scan.otherFields.findIndex(f => f.field.type === "text")];
    result.passwordlessLoginArray = [false];
    result.fieldHintFormArray = [false];
    result.submitTargets = [form.querySelector("button") as HTMLElement];
    result.entries = [];
    result.formRelevanceScores = [];
    result.allMatchingLogins = [];
    result.mostRelevantFormIndex = 0;
    ff.matchResult = result;
    ff.findLoginOp = { forms: [form], formIndexes: [0] };
    vi.spyOn(ff, "getMostRelevantForm").mockReturnValue({ bestFormIndex: 0 });
    vi.spyOn(ff, "submitForm").mockImplementation(() => {});
}

// Runs the same path a find result takes: scoring, then the automatic fill
function findAndFill(ff: any, entries: Entry[], hint?: any) {
    ff.findLoginsResultHandler(entries, hint);
    return ff.matchResult.entries[0] as any[];
}

function buildForm(html: string): HTMLFormElement {
    const form = document.createElement("form");
    form.innerHTML = html + '<button type="submit" id="submit">Next</button>';
    form.addEventListener("submit", e => e.preventDefault());
    document.body.appendChild(form);
    return form;
}

function input(form: HTMLFormElement, id: string): HTMLInputElement {
    return form.querySelector("#" + id) as HTMLInputElement;
}

beforeEach(() => {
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
    vi.spyOn(configManager, "siteConfigFor").mockReturnValue({} as any);
    configManager.current = {
        ...(configManager.current ?? {}),
        autoFillFieldsWithExistingValue: true
    } as any;
    document.body.innerHTML = "";
    port = { postMessage: vi.fn() };
    formUtils = new FormUtils(logger);
    saving = new FormSaving(port as any, logger, formUtils);
});

afterEach(() => {
    saving?.removeAllSubmitHandlers();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a three-step entry on a form that holds one step", () => {
    it("matches step 1 and fills only the customer field on a customer-only form", () => {
        const ff = makeFormFilling();
        const form = buildForm('<input type="text" id="customer" name="customer">');
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [threeStepEntry()]);

        expect(matched.matchedStep).toBe(1);
        expect(matched.lowFieldMatchRatio).toBe(false);
        expect(input(form, "customer").value).toBe("C-1");
    });

    it("keeps the memorable value out of an unrelated search box on the customer step", () => {
        const ff = makeFormFilling();
        const form = buildForm(
            '<input type="text" id="customer" name="customer"><input type="text" id="search" name="search">'
        );
        setUpForm(ff, form);
        // With a single entry, the existing field match ratio (the search box halves it) withholds
        // the automatic fill. A second entry and the UUID path skip that gate, so the fill happens
        // and the step is still chosen by scoring.
        const decoy = entryWith("decoy", [field("zip", "text", "Z-9")]);
        ff.matchResult.UUID = "bank";
        ff.matchResult.mustAutoFillForm = true;

        const [matched] = findAndFill(ff, [threeStepEntry(), decoy]);

        expect(matched.matchedStep).toBe(1);
        expect(input(form, "customer").value).toBe("C-1");
        expect(input(form, "search").value).toBe("");
        expect(input(form, "memorable")).toBeNull();
    });

    it("matches step 2 and fills only the memorable field on a memorable-only form", () => {
        const ff = makeFormFilling();
        const form = buildForm('<input type="text" id="memorable" name="memorable">');
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [threeStepEntry()]);

        expect(matched.matchedStep).toBe(2);
        expect(matched.lowFieldMatchRatio).toBe(false);
        expect(input(form, "memorable").value).toBe("M-2");
    });

    it("matches step 3 and fills the password on a password-only form", () => {
        const ff = makeFormFilling();
        const form = buildForm('<input type="password" id="password" name="password">');
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [threeStepEntry()]);

        expect(matched.matchedStep).toBe(3);
        expect(matched.lowFieldMatchRatio).toBe(false);
        expect(input(form, "password").value).toBe("P-3");
    });
});

describe("a multi-step entry on a form that holds every step", () => {
    it("matches the whole entry and fills all three fields on a merged single-page form", () => {
        const ff = makeFormFilling();
        const form = buildForm(
            '<input type="text" id="customer" name="customer">' +
                '<input type="text" id="memorable" name="memorable">' +
                '<input type="password" id="password" name="password">'
        );
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [threeStepEntry()]);

        expect(matched.matchedStep).toBe("all");
        expect(input(form, "customer").value).toBe("C-1");
        expect(input(form, "memorable").value).toBe("M-2");
        expect(input(form, "password").value).toBe("P-3");
    });

    it("prefers the whole entry for a username step and a password step on an ordinary login form", () => {
        const ff = makeFormFilling();
        const twoStep = entryWith("two", [
            field("username", "text", "alice", 1),
            field("password", "password", "secret", 2)
        ]);
        const form = buildForm(
            '<input type="text" id="username" name="username"><input type="password" id="password" name="password">'
        );
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [twoStep]);

        // Score calibration: the whole entry scores 126 and each step 31.5. The whole entry wins by a
        // wide margin on a full login form, so no extra margin is needed for it to win.
        const scan = formUtils.getFormFields(form, false, 50);
        const visible = (fields: any[]) =>
            fields.map(f => formUtils.isDOMElementVisible(f.DOMelement));
        const score = (fields: Field[]) =>
            (ff as any).calculateRelevanceScore(
                { ...twoStep, fields } as Entry,
                scan.pwFields,
                scan.otherFields,
                true,
                { punishWrongIDAndName: false },
                { other: visible(scan.otherFields), password: visible(scan.pwFields) }
            ).score;
        expect(score(twoStep.fields)).toBeCloseTo(126);
        expect(score([twoStep.fields[0]])).toBeCloseTo(31.5);
        expect(score([twoStep.fields[1]])).toBeCloseTo(31.5);

        expect(matched.matchedStep).toBe("all");
        expect(input(form, "username").value).toBe("alice");
        expect(input(form, "password").value).toBe("secret");
    });
});

describe("tie-breaks between step candidates", () => {
    // Two steps both use a field with id "code", so both score the same against a one-field form
    function tieEntry(): Entry {
        return entryWith("tie", [field("code", "text", "A", 1), field("code", "text", "B", 2)]);
    }

    it("prefers the step the sign-in flow expects", () => {
        const ff = makeFormFilling();
        const form = buildForm('<input type="text" id="code" name="code">');
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [tieEntry()], {
            expectedStep: 2,
            priorAutoSubmits: [],
            autoSubmitLimitReached: false
        });

        expect(matched.matchedStep).toBe(2);
        expect(input(form, "code").value).toBe("B");
    });

    it("falls back to the lowest step when there is no hint", () => {
        const ff = makeFormFilling();
        const form = buildForm('<input type="text" id="code" name="code">');
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [tieEntry()]);

        expect(matched.matchedStep).toBe(1);
        expect(input(form, "code").value).toBe("A");
    });
});

describe("unassigned fields in a multi-step entry", () => {
    // The password has no step, so it is unassigned and belongs with every step
    function entryWithUnassignedPassword(): Entry {
        return entryWith("mixed", [
            field("customer", "text", "C-1", 1),
            field("memorable", "text", "M-2", 2),
            field("password", "password", "P-3")
        ]);
    }

    it("includes the unassigned password with step 1", () => {
        const ff = makeFormFilling();
        const form = buildForm(
            '<input type="text" id="customer" name="customer"><input type="password" id="password" name="password">'
        );
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [entryWithUnassignedPassword()]);

        expect(matched.matchedStep).toBe(1);
        expect(input(form, "customer").value).toBe("C-1");
        expect(input(form, "password").value).toBe("P-3");
    });

    it("includes the unassigned password with step 2 and leaves step 1 out", () => {
        const ff = makeFormFilling();
        const form = buildForm(
            '<input type="text" id="memorable" name="memorable"><input type="password" id="password" name="password">'
        );
        setUpForm(ff, form);

        const [matched] = findAndFill(ff, [entryWithUnassignedPassword()]);

        expect(matched.matchedStep).toBe(2);
        expect(input(form, "memorable").value).toBe("M-2");
        expect(input(form, "password").value).toBe("P-3");
    });
});

describe("a single-step entry", () => {
    it("is scored as the whole entry with no matched step", () => {
        const ff = makeFormFilling();
        const single = entryWith("plain", [
            field("username", "text", "alice", 1),
            field("password", "password", "secret", 1)
        ]);
        const form = buildForm(
            '<input type="text" id="username" name="username"><input type="password" id="password" name="password">'
        );
        setUpForm(ff, form);
        const scan = formUtils.getFormFields(form, false, 50);
        const visibleCache = {
            other: scan.otherFields.map(f => formUtils.isDOMElementVisible(f.DOMelement)),
            password: scan.pwFields.map(f => formUtils.isDOMElementVisible(f.DOMelement))
        };
        const direct = (ff as any).calculateRelevanceScore(
            single,
            scan.pwFields,
            scan.otherFields,
            true,
            { punishWrongIDAndName: false },
            visibleCache
        );

        const [matched] = findAndFill(ff, [single]);

        expect(matched.matchedStep).toBeUndefined();
        expect(matched.relevanceScore).toBeCloseTo(direct.score);
        expect(matched.lowFieldMatchRatio).toBe(direct.lowFieldMatchRatio);
        expect(input(form, "username").value).toBe("alice");
        expect(input(form, "password").value).toBe("secret");
    });
});
