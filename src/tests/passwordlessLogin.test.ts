import { describe, expect, it } from "vitest";
import {
    isPasswordlessLoginForm,
    isUsernameAutocomplete,
    mayAutoSubmitForm
} from "../page/passwordlessLogin";

describe("isUsernameAutocomplete", () => {
    it.each([
        [["username"], true],
        [["username", "webauthn"], true],
        [["webauthn", "username"], true],
        [["username webauthn"], true],
        [["current-password"], false],
        [["nousername"], false],
        [["username-hint"], false],
        [["email"], false],
        [[], false],
        [undefined, false],
        [null, false]
    ])("%j is a username autocomplete: %s", (values, expected) => {
        expect(isUsernameAutocomplete(values as string[] | undefined)).toBe(expected);
    });
});

describe("isPasswordlessLoginForm", () => {
    it("is true for a form without a password field that has an autocomplete=username field", () => {
        expect(isPasswordlessLoginForm(false, [undefined, ["username"]])).toBe(true);
    });

    it("is false when the form has a password field, whatever its other fields say", () => {
        expect(isPasswordlessLoginForm(true, [["username"]])).toBe(false);
    });

    it("is false for a plain search box with no autocomplete hint", () => {
        expect(isPasswordlessLoginForm(false, [undefined])).toBe(false);
    });

    it("is false for a form with no fields", () => {
        expect(isPasswordlessLoginForm(false, [])).toBe(false);
    });
});

describe("mayAutoSubmitForm", () => {
    it.each([
        // passwordlessLogin, isMatchedLoginRequest, expected
        [false, false, true],
        [false, true, true],
        [true, false, false],
        [true, true, true]
    ])("passwordless %s, matched request %s: may submit %s", (passwordless, matched, expected) => {
        expect(mayAutoSubmitForm(passwordless, matched)).toBe(expected);
    });
});
