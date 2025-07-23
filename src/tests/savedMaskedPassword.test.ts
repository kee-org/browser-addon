// @vitest-environment jsdom
// C5 baseline: masked password values (sites that replace the password field with mask characters
// before or while Kee captures a submitted form) must never be offered to the background as a real
// password. These tests drive the REAL FormSaving class against a jsdom form and record what would
// be posted on the port. These are ordinary regression tests (the C5 gap is fixed in FormSaving).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSaving } from "../page/formSaving";
import { FormUtils } from "../page/formsUtils";
import type { MatchResult } from "../page/MatchResult";

// Characters a login script may use to mask a stored password.
const MASK_CHARS = ["*", "•", "●", "∙", "·"];
const MASKED_VALUES = [
    "********",
    "••••••••",
    "●●●●",
    "∙∙∙∙∙∙∙∙",
    "········",
    "*•*•",
    "•*•*•*"
];

// A value is "masked" when it is non-empty and every character is a mask character.
const isMaskedValue = (value: string) =>
    value.length > 0 && [...value].every(c => MASK_CHARS.includes(c));

const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
} as any;

let port: { postMessage: ReturnType<typeof vi.fn> };
let saving: FormSaving;

function buildForm(passwordCount: number) {
    document.body.innerHTML = "";
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="text" name="username" id="username" />
        ${Array.from({ length: passwordCount }, (_, i) => `<input type="password" name="password${i}" id="password${i}" />`).join("\n")}
        <button type="submit" id="submit">Log in</button>
    `;
    document.body.appendChild(form);
    const username = form.querySelector("#username") as HTMLInputElement;
    const passwords = Array.from(form.querySelectorAll("input[type=password]")) as HTMLInputElement[];
    const submit = form.querySelector("#submit") as HTMLElement;
    return { form, username, passwords, submit };
}

// Simulates the page submitting: the (optionally masking) site script has already changed the
// values, then the submit event reaches Kee's handler.
function submitForm(form: HTMLFormElement, submitButton: HTMLElement) {
    saving.addSubmitHandler(submitButton, form);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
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

// Desired: no offer carries a masked value as a password.
function expectNoMaskedPasswordOffered() {
    const offered = postedSubmittedData().flatMap(passwordFieldValues);
    expect(offered.filter(isMaskedValue)).toEqual([]);
}

function matchResultFor(
    passwordEl: HTMLInputElement,
    passwordValue: string,
    usernameEl: HTMLInputElement,
    usernameValue: string
): MatchResult {
    return {
        lastFilledPasswords: [{ DOMelement: passwordEl, value: passwordValue } as any],
        lastFilledOther: [{ DOMelement: usernameEl, value: usernameValue } as any]
    } as unknown as MatchResult;
}

beforeEach(() => {
    port = { postMessage: vi.fn() };
    saving = new FormSaving(port as any, logger, new FormUtils(logger));
});

afterEach(() => {
    saving?.removeAllSubmitHandlers();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

describe("C5: masked password values on save (form Kee did not fill)", () => {
    // Desired: a masked value is treated as "no password", so it is never offered as a password.
    it("a: username + '********' password (not filled by Kee) offers no masked password", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "********";
        submitForm(form, btn);
        expectNoMaskedPasswordOffered();
    });

    for (const masked of MASKED_VALUES) {
        it(`b: username 'alice' + masked password ${JSON.stringify(masked)} offers no masked password`, () => {
            const { form, username, passwords, submit: btn } = buildForm(1);
            username.value = "alice";
            passwords[0].value = masked;
            submitForm(form, btn);
            expectNoMaskedPasswordOffered();
        });
    }

    it("b: a masked password is not offered even though the username is also new", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "••••••••";
        submitForm(form, btn);
        expect(postedSubmittedData().every(sd => passwordFieldValues(sd).length === 0)).toBe(true);
    });
});

describe("C5: masked password values after Kee filled the real password", () => {
    // Kee filled "realpw" and the site then masked the value before Kee captured it. The only
    // thing that changed is the mask, so nothing new should be offered.
    it("c: filled password masked by the site before submit produces no offer at all", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "realpw";
        saving.updateMatchResult(matchResultFor(passwords[0], "realpw", username, "alice"));
        passwords[0].value = "********";
        submitForm(form, btn);
        expect(postedSubmittedData()).toHaveLength(0);
    });

    it("c: filled password masked by the site never appears as a password in an offer", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "realpw";
        saving.updateMatchResult(matchResultFor(passwords[0], "realpw", username, "alice"));
        passwords[0].value = "••••••••";
        submitForm(form, btn);
        expectNoMaskedPasswordOffered();
    });

    it("c (control): filled password that the user really changed is still offered", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "realpw";
        saving.updateMatchResult(matchResultFor(passwords[0], "realpw", username, "alice"));
        passwords[0].value = "newpw-123";
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(passwordFieldValues(offers[0])).toEqual(["newpw-123"]);
    });
});

describe("C5 negative controls: values that must still be offered", () => {
    it("d: a normal password is offered as a password", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "hunter2-correct";
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(passwordFieldValues(offers[0])).toEqual(["hunter2-correct"]);
    });

    it("d: a password containing asterisks among other characters is not treated as masked", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "pa**word1";
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(passwordFieldValues(offers[0])).toEqual(["pa**word1"]);
    });

    it("d: a single asterisk mixed with letters is not treated as masked", () => {
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "alice";
        passwords[0].value = "pass*word";
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(passwordFieldValues(offers[0])).toEqual(["pass*word"]);
    });

    it("d: an empty password with a changed username offers the username only (no password field)", () => {
        // Choice made here: no password was entered, so there is no password to offer. The
        // username was changed from what Kee filled, so a username-carrying offer is still made.
        // Current behaviour matches this.
        const { form, username, passwords, submit: btn } = buildForm(1);
        username.value = "bob";
        passwords[0].value = "";
        saving.updateMatchResult(matchResultFor(passwords[0], "realpw", username, "alice"));
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(passwordFieldValues(offers[0])).toEqual([]);
        expect(offers[0].fields.map((f: any) => f.value)).toEqual(["bob"]);
    });
});

describe("C5: registration form with two identical masked password fields", () => {
    it("e: two identical '********' password fields offer no masked password", () => {
        const { form, username, passwords, submit: btn } = buildForm(2);
        username.value = "alice";
        passwords[0].value = "********";
        passwords[1].value = "********";
        submitForm(form, btn);
        expectNoMaskedPasswordOffered();
    });

    it("e (control): two identical real passwords are offered as a registration", () => {
        const { form, username, passwords, submit: btn } = buildForm(2);
        username.value = "alice";
        passwords[0].value = "correct-horse";
        passwords[1].value = "correct-horse";
        submitForm(form, btn);
        const offers = postedSubmittedData();
        expect(offers).toHaveLength(1);
        expect(offers[0].isRegistrationForm).toBe(true);
        expect(passwordFieldValues(offers[0])).toEqual(["correct-horse"]);
    });
});
