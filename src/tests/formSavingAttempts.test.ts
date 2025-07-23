// @vitest-environment jsdom
// C1: Kee must recognise a second login attempt on the same page (e.g. after a wrong password),
// and must treat the click + submit pair for ONE attempt as a single attempt.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSaving } from "../page/formSaving";
import { FormUtils } from "../page/formsUtils";
import { configManager } from "../common/ConfigManager";

const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
} as any;

const DUPLICATE_WINDOW_MS = 1000;

let port: { postMessage: ReturnType<typeof vi.fn> };
let saving: FormSaving;

function buildForm(id: string) {
    const form = document.createElement("form");
    form.id = id;
    form.innerHTML = `
        <input type="text" name="username" id="${id}-username" />
        <input type="password" name="password" id="${id}-password" />
        <button type="submit" id="${id}-submit">Log in</button>
    `;
    // Stop jsdom navigating; Kee's listeners still see the submit event.
    form.addEventListener("submit", e => e.preventDefault());
    document.body.appendChild(form);
    return {
        form,
        username: form.querySelector("input[name=username]") as HTMLInputElement,
        password: form.querySelector("input[type=password]") as HTMLInputElement,
        submit: form.querySelector("button") as HTMLElement
    };
}

function clickSubmitButton(btn: HTMLElement) {
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function submitForm(form: HTMLFormElement) {
    form.dispatchEvent(new Event("submit", { cancelable: true }));
}

// One user attempt in a browser: the click on the submit button, then the form's submit event.
function attempt(form: HTMLFormElement, btn: HTMLElement) {
    clickSubmitButton(btn);
    submitForm(form);
}

function postedSubmittedData(): any[] {
    return port.postMessage.mock.calls
        .map(c => c[0])
        .filter(m => m && m.submittedData)
        .map(m => m.submittedData);
}

function passwordFieldValues(sd: any): string[] {
    return sd.fields.filter((f: any) => f.type === "password").map((f: any) => f.value);
}

function usernameFieldValues(sd: any): string[] {
    return sd.fields.filter((f: any) => f.type === "text").map((f: any) => f.value);
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    port = { postMessage: vi.fn() };
    saving = new FormSaving(port as any, logger, new FormUtils(logger));
});

afterEach(() => {
    saving?.removeAllSubmitHandlers();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("C1: a second attempt on the same page is evaluated", () => {
    it("(a) wrong password then corrected password on the same form, no rescan: two offers", () => {
        const { form, username, password, submit } = buildForm("login");
        saving.addSubmitHandler(submit, form);

        username.value = "alice";
        password.value = "wrong-pw";
        attempt(form, submit);

        // The user corrects the password a few seconds later; the page does not reload or add inputs.
        vi.advanceTimersByTime(5000);
        password.value = "correct-horse";
        attempt(form, submit);

        const offers = postedSubmittedData();
        expect(offers).toHaveLength(2);
        expect(passwordFieldValues(offers[0])).toEqual(["wrong-pw"]);
        expect(passwordFieldValues(offers[1])).toEqual(["correct-horse"]);
        expect(usernameFieldValues(offers[1])).toEqual(["alice"]);
    });

    it("(b) click on the submit button followed by the form's submit event posts exactly one message", () => {
        const { form, username, password, submit } = buildForm("login");
        saving.addSubmitHandler(submit, form);

        username.value = "alice";
        password.value = "hunter2-correct";
        attempt(form, submit);

        expect(postedSubmittedData()).toHaveLength(1);
    });

    it("(c) the same click + submit pair separated by more than the window posts two", () => {
        const { form, username, password, submit } = buildForm("login");
        saving.addSubmitHandler(submit, form);

        username.value = "alice";
        password.value = "hunter2-correct";
        clickSubmitButton(submit);
        vi.advanceTimersByTime(DUPLICATE_WINDOW_MS + 1);
        submitForm(form);

        expect(postedSubmittedData()).toHaveLength(2);
    });

    it("(d) two different forms submitted in quick succession each post", () => {
        const a = buildForm("formA");
        const b = buildForm("formB");
        saving.addSubmitHandler(a.submit, a.form);
        saving.addSubmitHandler(b.submit, b.form);

        a.username.value = "alice";
        a.password.value = "alice-pw";
        attempt(a.form, a.submit);

        b.username.value = "bob";
        b.password.value = "bob-pw";
        attempt(b.form, b.submit);

        const offers = postedSubmittedData();
        expect(offers).toHaveLength(2);
        expect(usernameFieldValues(offers[0])).toEqual(["alice"]);
        expect(usernameFieldValues(offers[1])).toEqual(["bob"]);
    });

    it("(e) re-attaching handlers for the same target and form twice does not stack listeners", () => {
        const { form, username, password, submit } = buildForm("login");
        const addListenerSpy = vi.spyOn(form, "addEventListener");

        saving.addSubmitHandler(submit, form);
        saving.addSubmitHandler(submit, form);

        const submitListenerCalls = addListenerSpy.mock.calls.filter(c => c[0] === "submit");
        expect(submitListenerCalls).toHaveLength(1);

        username.value = "alice";
        password.value = "hunter2-correct";
        attempt(form, submit);

        expect(postedSubmittedData()).toHaveLength(1);
    });

    it("(f) preventSaveNotification site config still suppresses the offer", () => {
        const { form, username, password, submit } = buildForm("login");
        saving.addSubmitHandler(submit, form);
        const siteConfigSpy = vi
            .spyOn(configManager, "siteConfigFor")
            .mockReturnValue({ preventSaveNotification: true } as any);

        username.value = "alice";
        password.value = "hunter2-correct";
        attempt(form, submit);
        vi.advanceTimersByTime(5000);
        attempt(form, submit);

        expect(siteConfigSpy).toHaveBeenCalled();
        expect(postedSubmittedData()).toHaveLength(0);
    });
});

describe("Enter in a login field is a submit attempt", () => {
    function keyEvent(key: string, extra: { isComposing?: boolean; keyCode?: number } = {}) {
        const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        Object.defineProperty(e, "isComposing", { value: extra.isComposing ?? false });
        if (extra.keyCode !== undefined) Object.defineProperty(e, "keyCode", { value: extra.keyCode });
        return e;
    }

    function pressKey(field: HTMLElement, key: string, extra?: { isComposing?: boolean; keyCode?: number }) {
        field.dispatchEvent(keyEvent(key, extra));
    }

    // Same shape as the pseudo form built by scanForOrphanedFields: inputs outside any real form,
    // with no-op listener methods and no submit event.
    function buildPseudoForm() {
        const username = document.createElement("input");
        username.type = "text";
        username.name = "user";
        const password = document.createElement("input");
        password.type = "password";
        password.name = "pass";
        document.body.append(username, password);
        const elements: HTMLElement[] = [username, password];
        const pseudoForm: any = {
            elements,
            id: "Kee-pseudo-form",
            name: "Kee-pseudo-form",
            ownerDocument: document,
            getElementsByTagName: () => elements,
            querySelectorAll: () => [],
            submit: () => undefined,
            offsetParent: true,
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        };
        return { pseudoForm: pseudoForm as HTMLFormElement, username, password };
    }

    it("Enter in a passed password field posts exactly one save offer", () => {
        const { form, username, password, submit } = buildForm("enter1");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter");

        expect(postedSubmittedData()).toHaveLength(1);
    });

    it("a key other than Enter does nothing", () => {
        const { form, username, password, submit } = buildForm("enter2");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "a");
        pressKey(password, "Tab");

        expect(postedSubmittedData()).toHaveLength(0);
    });

    it("Enter during IME composition does nothing", () => {
        const { form, username, password, submit } = buildForm("enter3");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter", { isComposing: true });

        expect(postedSubmittedData()).toHaveLength(0);
    });

    it("Enter with keyCode 229 (IME processing) does nothing", () => {
        const { form, username, password, submit } = buildForm("enter4");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter", { keyCode: 229 });

        expect(postedSubmittedData()).toHaveLength(0);
    });

    it("Enter in a pseudo form's field gets a save offer", () => {
        const { pseudoForm, username, password } = buildPseudoForm();
        saving.addSubmitHandler(null, pseudoForm, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter");

        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(usernameFieldValues(offers[0])).toEqual(["alice"]);
        expect(passwordFieldValues(offers[0])).toEqual(["hunter2-correct"]);
    });

    it("Enter followed by the form's submit event within the window counts once", () => {
        const { form, username, password, submit } = buildForm("enter5");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter");
        submitForm(form);

        expect(postedSubmittedData()).toHaveLength(1);
    });

    it("Enter presses separated by more than the window each count", () => {
        const { form, username, password, submit } = buildForm("enter6");
        saving.addSubmitHandler(submit, form, [password]);

        username.value = "alice";
        password.value = "wrong-pw";
        pressKey(password, "Enter");
        vi.advanceTimersByTime(DUPLICATE_WINDOW_MS + 1);
        password.value = "correct-horse";
        pressKey(password, "Enter");

        expect(postedSubmittedData()).toHaveLength(2);
    });

    it("removeAllSubmitHandlers removes the Enter listener", () => {
        const { form, username, password, submit } = buildForm("enter7");
        saving.addSubmitHandler(submit, form, [password]);
        saving.removeAllSubmitHandlers();

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter");

        expect(postedSubmittedData()).toHaveLength(0);
    });

    it("calling addSubmitHandler twice for the same form attaches one Enter listener per field", () => {
        const { form, username, password, submit } = buildForm("enter8");
        const keydownSpy = vi.spyOn(password, "addEventListener");

        saving.addSubmitHandler(submit, form, [password]);
        saving.addSubmitHandler(submit, form, [password]);

        const keydownCalls = keydownSpy.mock.calls.filter(c => c[0] === "keydown");
        expect(keydownCalls).toHaveLength(1);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(password, "Enter");
        expect(postedSubmittedData()).toHaveLength(1);
    });

    it("a rescan attaches Enter listeners only to fields that are new", () => {
        const { form, username, password, submit } = buildForm("enter9");
        const usernameSpy = vi.spyOn(username, "addEventListener");

        saving.addSubmitHandler(submit, form, [password]);
        saving.addSubmitHandler(submit, form, [password, username, null]);

        expect(usernameSpy.mock.calls.filter(c => c[0] === "keydown")).toHaveLength(1);

        username.value = "alice";
        password.value = "hunter2-correct";
        pressKey(username, "Enter");
        expect(postedSubmittedData()).toHaveLength(1);
    });
});
