// @vitest-environment jsdom
// Automatic submits are held back when the sign-in flow says they must not happen again: the flow has
// reached its limit, or Kee already auto-submitted this same form a moment ago. Kee still fills the form.
// Manual fills are never affected.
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
import type { FlowHint } from "../common/signInFlowTypes";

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

function makeFormFilling(overrides: Record<string, unknown> = {}): any {
    const config = {
        autoFillForms: true,
        autoFillFormsWithMultipleMatches: false,
        autoSubmitForms: true,
        autoSubmitMatchedForms: false,
        manualSubmitOverrideProhibited: false,
        ...overrides
    } as any;
    const store = {
        state: { KeePassDatabases: [{ fileName: "db.kdbx", sessionFeatures: [] }] }
    } as any;
    return new FormFilling(store, port as any, formUtils, saving, logger, config, vi.fn()) as any;
}

function makeEntry(uuid: string, username: string): Entry {
    const entry = new Entry({
        uuid,
        title: uuid,
        database: new Database({ fileName: "db.kdbx" }),
        fields: [
            new Field({
                name: "Username",
                type: "text",
                value: username,
                locators: [new Locator({ id: "username", type: "text" })]
            }),
            new Field({
                name: "Password",
                type: "password",
                value: "pw-" + username,
                locators: [new Locator({ id: "password", type: "password" })]
            })
        ]
    });
    entry.relevanceScore = 1;
    return entry;
}

function hint(partial: Partial<FlowHint> = {}): FlowHint {
    return {
        expectedStep: 2,
        priorAutoSubmits: [],
        autoSubmitLimitReached: false,
        ...partial
    };
}

// A username and a password field, with a submit button
function loginForm(): HTMLFormElement {
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="text" id="username" name="username" />
        <input type="password" id="password" name="password" />
        <button type="submit" id="submit">Log in</button>
    `;
    form.addEventListener("submit", e => e.preventDefault());
    document.body.appendChild(form);
    return form;
}

function input(form: HTMLFormElement, id: string): HTMLInputElement {
    return form.querySelector("#" + id) as HTMLInputElement;
}

// Builds the form scan the way the real find pass does, and sets up the match result for it
function setUpForm(ff: any, form: HTMLFormElement) {
    const scan = formUtils.getFormFields(form, false, 50);
    const result = new MatchResult();
    result.forms = [form];
    result.passwordFieldsArray = [scan.pwFields];
    result.otherFieldsArray = [scan.otherFields];
    result.usernameIndexArray = [scan.actualUsernameIndex];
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
    return vi.spyOn(ff, "submitForm").mockImplementation(() => {});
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

describe("automatic submit safety in the sign-in flow", () => {
    // Runs an automatic find-and-fill for one matching entry on a login form
    function autoRun(ff: any, form: HTMLFormElement, flowHint?: FlowHint) {
        const submit = setUpForm(ff, form);
        ff.findLoginsResultHandler([makeEntry("alice", "alice")], flowHint);
        return submit;
    }

    it("auto-submits when the flow gives no hint (control)", () => {
        const ff = makeFormFilling();
        const form = loginForm();

        const submit = autoRun(ff, form);

        expect(input(form, "password").value).toBe("pw-alice");
        expect(submit).toHaveBeenCalledTimes(1);
    });

    it("fills but does not submit a form Kee auto-submitted a moment ago", () => {
        const ff = makeFormFilling();
        const form = loginForm();
        const signature = (saving as any).formSignatureFor(form);

        const submit = autoRun(
            ff,
            form,
            hint({ priorAutoSubmits: [{ formSignature: signature, at: Date.now() }] })
        );

        expect(input(form, "password").value).toBe("pw-alice");
        expect(submit).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(
            "Kee submitted this form a moment ago and the site is showing it again, so it is filled but not submitted"
        );
    });

    it("still auto-submits when the earlier auto-submit was for a different form", () => {
        const ff = makeFormFilling();
        const form = loginForm();

        const submit = autoRun(
            ff,
            form,
            hint({ priorAutoSubmits: [{ formSignature: "text:other:other", at: Date.now() }] })
        );

        expect(input(form, "password").value).toBe("pw-alice");
        expect(submit).toHaveBeenCalledTimes(1);
    });

    it("fills but does not submit once the flow's auto-submit limit is reached", () => {
        const ff = makeFormFilling();
        const form = loginForm();

        const submit = autoRun(ff, form, hint({ autoSubmitLimitReached: true }));

        expect(input(form, "password").value).toBe("pw-alice");
        expect(submit).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(
            "Kee has already submitted this sign-in several times, so this form is filled but not submitted"
        );
    });

    it("still submits a manual fill of the same form", () => {
        const ff = makeFormFilling({
            autoFillForms: false,
            autoSubmitForms: false,
            autoSubmitMatchedForms: true
        });
        const form = loginForm();
        const signature = (saving as any).formSignatureFor(form);
        const submit = setUpForm(ff, form);
        ff.findLoginsResultHandler(
            [makeEntry("alice", "alice")],
            hint({
                priorAutoSubmits: [{ formSignature: signature, at: Date.now() }],
                autoSubmitLimitReached: true
            })
        );
        expect(submit).not.toHaveBeenCalled();

        ff.fillAndSubmit(false, 0, 0);

        expect(input(form, "password").value).toBe("pw-alice");
        expect(submit).toHaveBeenCalledTimes(1);
    });

    it("computes the same signature on the fill side as formSaving does on submit", () => {
        const ff = makeFormFilling({ autoFillForms: false, autoSubmitForms: false });
        const form = loginForm();
        setUpForm(ff, form);
        ff.findLoginsResultHandler([makeEntry("alice", "alice")]);
        const fillSide = ff.matchResult;

        // The password field is empty here, as it is when the form is first scanned
        expect(input(form, "password").value).toBe("");
        const emptySignature = ff.formSignatureOfFields(
            fillSide.passwordFieldsArray[0],
            fillSide.otherFieldsArray[0]
        );
        expect(emptySignature).not.toBe("");
        expect(emptySignature).toBe((saving as any).formSignatureFor(form));

        // And again once Kee has filled the password field
        input(form, "password").value = "pw-alice";
        expect(
            ff.formSignatureOfFields(fillSide.passwordFieldsArray[0], fillSide.otherFieldsArray[0])
        ).toBe((saving as any).formSignatureFor(form));
    });
});
