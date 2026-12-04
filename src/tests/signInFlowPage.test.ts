// @vitest-environment jsdom
// Page side of the sign-in flow: the form signature shared by the fill and submit sides, the
// submitStep sent with each submit, and the entryFilled / auto-submit reports. No value except the
// one inside submittedData.fields may appear in any message.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSaving } from "../page/formSaving";
import { FormFilling } from "../page/formFilling";
import { FormUtils, formSignatureOf } from "../page/formsUtils";
import { MatchResult } from "../page/MatchResult";
import { MatchedField } from "../page/MatchedField";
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

const TYPED_PASSWORD = "typed-secret-pw";
const FILLED_PASSWORD = "filled-secret-pw";

// jsdom rejects the window object the fill code passes as the event view, so the view is dropped here
class JsdomUIEvent extends UIEvent {
    constructor(type: string, init?: UIEventInit) {
        super(type, { ...init, view: null });
    }
}

let port: { postMessage: ReturnType<typeof vi.fn> };
let formUtils: FormUtils;
let saving: FormSaving;

function messages(): any[] {
    return port.postMessage.mock.calls.map(c => c[0]);
}

function buildLoginForm() {
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="text" name="username" id="username" />
        <input type="password" name="password" id="password" />
        <button type="submit" id="submit">Log in</button>
    `;
    form.addEventListener("submit", e => e.preventDefault());
    document.body.appendChild(form);
    return {
        form,
        username: form.querySelector("#username") as HTMLInputElement,
        password: form.querySelector("#password") as HTMLInputElement,
        submit: form.querySelector("#submit") as HTMLElement
    };
}

function buildUsernameOnlyForm() {
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="text" name="user" id="user" />
        <button type="submit" id="next">Next</button>
    `;
    form.addEventListener("submit", e => e.preventDefault());
    document.body.appendChild(form);
    return {
        form,
        username: form.querySelector("#user") as HTMLInputElement,
        submit: form.querySelector("#next") as HTMLElement
    };
}

function submit(form: HTMLFormElement, btn: HTMLElement) {
    saving.addSubmitHandler(btn, form);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
}

// Kee filled alice / FILLED_PASSWORD into the form, so the match result records those fields.
function keeFilled(
    username: HTMLInputElement,
    password: HTMLInputElement | null,
    uuid = "uuid-1",
    dbFileName = "db.kdbx"
): MatchResult {
    const result = new MatchResult();
    result.lastFilledOther = [{ DOMelement: username, value: "alice" } as any];
    result.lastFilledPasswords = password
        ? [{ DOMelement: password, value: FILLED_PASSWORD } as any]
        : [];
    result.UUID = uuid;
    result.dbFileName = dbFileName;
    return result;
}

function matched(el: HTMLInputElement, type: "password" | "text", value = ""): MatchedField {
    return {
        field: new Field({
            name: el.name,
            type,
            value,
            locators: [new Locator({ id: el.id, name: el.name, type: el.type })]
        }),
        DOMelement: el,
        highestScore: null
    } as any;
}

// Scans the way the fill side does (getFormFields with isSubmission false) and returns the signature.
function fillSideSignature(form: HTMLFormElement): string {
    const scan = formUtils.getFormFields(form, false, 50);
    return formSignatureOf([...scan.pwFields, ...scan.otherFields], el =>
        formUtils.isDOMElementVisible(el)
    );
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

describe("formSignatureOf", () => {
    const visible = () => true;

    it("does not depend on the order of the fields", () => {
        const { username, password } = buildLoginForm();
        const a = [matched(username, "text"), matched(password, "password")];
        const b = [matched(password, "password"), matched(username, "text")];
        expect(formSignatureOf(a, visible)).toBe(formSignatureOf(b, visible));
    });

    it("counts a locator that appears twice once", () => {
        const { username } = buildLoginForm();
        const once = formSignatureOf([matched(username, "text")], visible);
        const twice = formSignatureOf(
            [matched(username, "text"), matched(username, "text")],
            visible
        );
        expect(twice).toBe(once);
    });

    it("ignores hidden fields", () => {
        const { username, password } = buildLoginForm();
        const withHidden = formSignatureOf(
            [matched(username, "text"), matched(password, "password")],
            el => el !== password
        );
        const onlyUser = formSignatureOf([matched(username, "text")], visible);
        expect(withHidden).toBe(onlyUser);
    });

    it("ignores fields that are neither password nor text", () => {
        const { username } = buildLoginForm();
        const checkbox = matched(username, "text");
        checkbox.field = new Field({
            name: "remember",
            type: "boolean",
            value: "KEEFOX_CHECKED_FLAG_TRUE",
            locators: [new Locator({ id: "remember", type: "checkbox" })]
        });
        expect(formSignatureOf([matched(username, "text"), checkbox], visible)).toBe(
            formSignatureOf([matched(username, "text")], visible)
        );
    });

    it("contains no field values", () => {
        const { username, password } = buildLoginForm();
        const signature = formSignatureOf(
            [
                matched(username, "text", "alice-value"),
                matched(password, "password", TYPED_PASSWORD)
            ],
            visible
        );
        expect(signature).toBe("password:password:password|text:username:username");
        expect(signature).not.toContain("alice-value");
        expect(signature).not.toContain(TYPED_PASSWORD);
    });

    it("gives the same signature from the fill-side and submit-side scans of one form", () => {
        const { form, username, password } = buildLoginForm();
        username.value = "alice";
        password.value = TYPED_PASSWORD;

        const submitSide = formUtils.getFormFields(form, true, 50);
        const submitSignature = formSignatureOf(
            [...submitSide.pwFields, ...submitSide.otherFields],
            el => formUtils.isDOMElementVisible(el)
        );
        expect(submitSignature).toBe(fillSideSignature(form));
    });

    it("gives the same signature from both scans when the password field is empty", () => {
        // The submit scan drops an empty password, so the signature must come from the fill-side scan
        const { form, username } = buildLoginForm();
        username.value = "alice";

        const submitSide = formUtils.getFormFields(form, true, 50);
        const submitOnly = formSignatureOf(
            [...submitSide.pwFields, ...submitSide.otherFields],
            el => formUtils.isDOMElementVisible(el)
        );
        expect(submitOnly).not.toBe(fillSideSignature(form));
        expect(fillSideSignature(form)).toBe("password:password:password|text:username:username");
    });
});

describe("submitStep on a typed submit", () => {
    it("reports both roles, a typed username and the username locator", () => {
        const { form, username, password, submit: btn } = buildLoginForm();
        username.value = "alice";
        password.value = TYPED_PASSWORD;

        submit(form, btn);

        const sent = messages().find(m => m && m.submittedData);
        expect(sent).toBeDefined();
        expect(sent.submitStep).toEqual({
            formSignature: "password:password:password|text:username:username",
            roles: ["username", "password"],
            trusted: false,
            autoSubmitted: false,
            usernameOrigin: "typed",
            usernameLocator: { type: "text", id: "username", name: "username" }
        });
    });

    it("reports a username-only step with the username role", () => {
        const { form, username, submit: btn } = buildUsernameOnlyForm();
        username.value = "alice";

        submit(form, btn);

        const sent = messages().find(m => m && m.submittedData);
        expect(sent).toBeDefined();
        expect(sent.submitStep.roles).toEqual(["username"]);
        expect(sent.submitStep.usernameOrigin).toBe("typed");
    });

    it("never puts a password value in a message outside submittedData.fields", () => {
        const { form, username, password, submit: btn } = buildLoginForm();
        username.value = "alice";
        password.value = TYPED_PASSWORD;

        submit(form, btn);

        for (const m of messages()) {
            const { submittedData, ...rest } = m;
            expect(JSON.stringify(rest)).not.toContain(TYPED_PASSWORD);
            if (submittedData) {
                expect(JSON.stringify(submittedData.fields)).toContain(TYPED_PASSWORD);
            }
        }
        expect(JSON.stringify(messages())).toContain(TYPED_PASSWORD);
    });
});

describe("submitStep after Kee filled the form", () => {
    it("an unchanged submit posts filledLoginSubmitted with the filled origin and entry", () => {
        const { form, username, password, submit: btn } = buildLoginForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;
        saving.updateMatchResult(keeFilled(username, password));

        submit(form, btn);

        const sent = messages().find(m => m && m.filledLoginSubmitted);
        expect(sent).toBeDefined();
        expect(sent.filledLoginSubmitted.username).toBe("alice");
        expect(sent.submitStep.usernameOrigin).toBe("filled");
        expect(sent.submitStep.roles).toEqual(["username", "password"]);
        expect(sent.submitStep.autoSubmitted).toBe(false);
        expect(sent.submitStep.filledEntry).toEqual({ uuid: "uuid-1", dbFileName: "db.kdbx" });
        expect(JSON.stringify(messages())).not.toContain(FILLED_PASSWORD);
    });

    it("does not attach filledEntry when Kee filled nothing into this form", () => {
        const { form, username, password, submit: btn } = buildLoginForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;
        const other = buildLoginForm();
        saving.updateMatchResult(keeFilled(other.username, other.password));

        submit(form, btn);

        // The fields were not Kee's, so this is a normal offer rather than an unchanged Kee fill
        const sent = messages().find(m => m && m.submittedData);
        expect(sent.submitStep.filledEntry).toBeUndefined();
        expect(sent.submitStep.usernameOrigin).toBe("typed");
    });
});

describe("reportAutoSubmit", () => {
    it("posts an auto-submit as trusted and autoSubmitted, with the filled entry", () => {
        const { form, username, password } = buildLoginForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;
        saving.updateMatchResult(keeFilled(username, password));

        saving.reportAutoSubmit(form, { uuid: "uuid-1", dbFileName: "db.kdbx" });

        expect(port.postMessage).toHaveBeenCalledTimes(1);
        const sent = messages()[0];
        expect(sent.filledLoginSubmitted.username).toBe("alice");
        expect(sent.submitStep.autoSubmitted).toBe(true);
        expect(sent.submitStep.trusted).toBe(true);
        expect(sent.submitStep.usernameOrigin).toBe("filled");
        expect(sent.submitStep.filledEntry).toEqual({ uuid: "uuid-1", dbFileName: "db.kdbx" });
        expect(sent.submitStep.roles).toEqual(["username", "password"]);
        expect(JSON.stringify(sent)).not.toContain(FILLED_PASSWORD);
    });

    it("still reports when the site asks for no save notification", () => {
        vi.mocked(configManager.siteConfigFor).mockReturnValue({
            preventSaveNotification: true
        } as any);
        const { form, username, password } = buildLoginForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;

        saving.reportAutoSubmit(form, { uuid: "uuid-1", dbFileName: "db.kdbx" });

        expect(messages().some(m => m && m.filledLoginSubmitted)).toBe(true);
    });
});

describe("entryFilled from formFilling", () => {
    function makeFormFilling(autoFillForms: boolean, autoSubmitForms = false) {
        const config = {
            autoFillForms,
            autoFillFormsWithMultipleMatches: true,
            autoSubmitForms,
            autoSubmitMatchedForms: false,
            manualSubmitOverrideProhibited: false
        } as any;
        const store = {
            state: { KeePassDatabases: [{ fileName: "db.kdbx", sessionFeatures: [] }] }
        } as any;
        const ff = new FormFilling(store, port as any, formUtils, saving, logger, config, vi.fn());
        return ff as any;
    }

    // A login form with empty fields and the entry's fields matched to them, as a scan would leave them
    function prepare(ff: any, username: HTMLInputElement, password: HTMLInputElement) {
        const entry = new Entry({
            uuid: "entry-1",
            database: new Database({ fileName: "db.kdbx" }),
            fields: [
                new Field({
                    name: "Username",
                    type: "text",
                    value: "alice",
                    locators: [new Locator({ id: "username", type: "text" })]
                }),
                new Field({
                    name: "Password",
                    type: "password",
                    value: FILLED_PASSWORD,
                    locators: [new Locator({ id: "password", type: "password" })]
                })
            ]
        });
        entry.relevanceScore = 1;

        const result = new MatchResult();
        result.forms = [username.form];
        result.passwordFieldsArray = [[matched(password, "password")]];
        result.otherFieldsArray = [[matched(username, "text")]];
        result.usernameIndexArray = [0];
        result.passwordlessLoginArray = [false];
        result.fieldHintFormArray = [false];
        result.entries = [[entry]];
        result.formRelevanceScores = [1];
        result.mostRelevantFormIndex = 0;
        result.submitTargets = [];
        result.allMatchingLogins = [entry];
        ff.matchResult = result;
        return entry;
    }

    function entryFilledMessages(): any[] {
        return messages().filter(m => m && m.entryFilled);
    }

    it("posts entryFilled with manual false after an automatic fill", () => {
        const ff = makeFormFilling(true);
        const { username, password } = buildLoginForm();
        prepare(ff, username, password);
        vi.spyOn(ff, "getMostRelevantForm").mockReturnValue({ bestFormIndex: 0 });

        ff.fillAndSubmit(true);

        expect(username.value).toBe("alice");
        expect(password.value).toBe(FILLED_PASSWORD);
        expect(entryFilledMessages()).toEqual([
            {
                entryFilled: {
                    url: window.document.URL,
                    uuid: "entry-1",
                    dbFileName: "db.kdbx",
                    manual: false
                }
            }
        ]);
        expect(JSON.stringify(entryFilledMessages())).not.toContain(FILLED_PASSWORD);
    });

    it("reports Kee's own automatic submit before the save handlers are removed", () => {
        const ff = makeFormFilling(true, true);
        // findSubmitButton reads these caches, which findMatchesInThisFrame normally sets up
        ff.semanticWhitelistCache = {};
        ff.semanticBlacklistCache = {};
        const { username, password } = buildLoginForm();
        prepare(ff, username, password);
        vi.spyOn(ff, "getMostRelevantForm").mockReturnValue({ bestFormIndex: 0 });
        const reportSpy = vi.spyOn(saving, "reportAutoSubmit");

        ff.fillAndSubmit(true);

        expect(reportSpy).toHaveBeenCalledWith(username.form, {
            uuid: "entry-1",
            dbFileName: "db.kdbx"
        });
        const sent = messages().find(m => m && m.filledLoginSubmitted);
        expect(sent).toBeDefined();
        expect(sent.submitStep.autoSubmitted).toBe(true);
        expect(sent.submitStep.trusted).toBe(true);
        // The entries list sent before the fill is existing behaviour and is not checked here
        const signals = messages().filter(m => m && !m.entries);
        expect(JSON.stringify(signals)).not.toContain(FILLED_PASSWORD);
    });

    it("does not post entryFilled when nothing was filled", () => {
        const ff = makeFormFilling(false);
        const { username, password } = buildLoginForm();
        prepare(ff, username, password);
        vi.spyOn(ff, "getMostRelevantForm").mockReturnValue({ bestFormIndex: 0 });

        ff.fillAndSubmit(true);

        expect(username.value).toBe("");
        expect(password.value).toBe("");
        expect(entryFilledMessages()).toEqual([]);
    });
});
