// @vitest-environment jsdom
// C7: when the user submits the credentials Kee filled in, unchanged, the page sends a
// filledLoginSubmitted signal (username only, never the password). Any change keeps the normal
// submittedData offer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSaving } from "../page/formSaving";
import { FormUtils } from "../page/formsUtils";
import { configManager } from "../common/ConfigManager";
import type { MatchResult } from "../page/MatchResult";

const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
} as any;

const FILLED_PASSWORD = "filled-secret-pw";

let port: { postMessage: ReturnType<typeof vi.fn> };
let saving: FormSaving;

function buildForm() {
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

// Kee filled alice / FILLED_PASSWORD into the form, so the match result records those fields.
function filledBy(username: HTMLInputElement, password: HTMLInputElement): MatchResult {
    return {
        lastFilledOther: [{ DOMelement: username, value: "alice" } as any],
        lastFilledPasswords: [{ DOMelement: password, value: FILLED_PASSWORD } as any]
    } as unknown as MatchResult;
}

function messages(): any[] {
    return port.postMessage.mock.calls.map(c => c[0]);
}

function submit(form: HTMLFormElement, btn: HTMLElement) {
    saving.addSubmitHandler(btn, form);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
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

describe("C7: filledLoginSubmitted", () => {
    it("unchanged Kee-filled credentials post filledLoginSubmitted with the username only", () => {
        const { form, username, password, submit: btn } = buildForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;
        saving.updateMatchResult(filledBy(username, password));

        submit(form, btn);

        const signals = messages().filter(m => m && m.filledLoginSubmitted);
        expect(signals).toHaveLength(1);
        expect(signals[0].filledLoginSubmitted.username).toBe("alice");
        expect(typeof signals[0].filledLoginSubmitted.url).toBe("string");
        expect(messages().some(m => m && m.submittedData)).toBe(false);
        // The password must not appear anywhere in what is posted.
        expect(JSON.stringify(port.postMessage.mock.calls)).not.toContain(FILLED_PASSWORD);
    });

    it("a changed password posts submittedData and not filledLoginSubmitted", () => {
        const { form, username, password, submit: btn } = buildForm();
        username.value = "alice";
        password.value = "user-typed-pw";
        saving.updateMatchResult(filledBy(username, password));

        submit(form, btn);

        expect(messages().some(m => m && m.submittedData)).toBe(true);
        expect(messages().some(m => m && m.filledLoginSubmitted)).toBe(false);
    });

    it("a changed username posts submittedData and not filledLoginSubmitted", () => {
        const { form, username, password, submit: btn } = buildForm();
        username.value = "bob";
        password.value = FILLED_PASSWORD;
        saving.updateMatchResult(filledBy(username, password));

        submit(form, btn);

        expect(messages().some(m => m && m.submittedData)).toBe(true);
        expect(messages().some(m => m && m.filledLoginSubmitted)).toBe(false);
    });

    it("a site with preventSaveNotification posts neither message", () => {
        vi.spyOn(configManager, "siteConfigFor").mockReturnValue({
            preventSaveNotification: true
        } as any);
        const { form, username, password, submit: btn } = buildForm();
        username.value = "alice";
        password.value = FILLED_PASSWORD;
        saving.updateMatchResult(filledBy(username, password));

        submit(form, btn);

        expect(port.postMessage).not.toHaveBeenCalled();
    });
});
