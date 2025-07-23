// Password-less login forms. The first page of many two-step logins (Google, Microsoft, Apple,
// banks) has only an identifier field, marked with the HTML autocomplete value "username" and no
// password field. Kee fills such a form but never submits it, because the user is still on the
// first step of the login.
//
// Registration and "forgot password" forms can also carry autocomplete="username". They count as
// password-less login forms too. That is acceptable because they are never auto-submitted.

// True if the field's autocomplete tokens include "username" as a whole token. "username webauthn"
// counts. "nousername" and "username-hint" do not.
export function isUsernameAutocomplete(autocompleteValues: string[] | null | undefined): boolean {
    return (autocompleteValues ?? []).some(value => value.trim().split(/\s+/).includes("username"));
}

// A form with no password field is a password-less login form when one of its fields is marked
// autocomplete=username. The caller keeps the other skip rules for forms.
export function isPasswordlessLoginForm(
    hasPasswordField: boolean,
    fieldsAutocompleteValues: (string[] | null | undefined)[]
): boolean {
    return !hasPasswordField && fieldsAutocompleteValues.some(isUsernameAutocomplete);
}

// Whether a form may be submitted by Kee. A password-less login form is filled but never submitted
// automatically, whatever the entry or the global settings say. Manual fills (from the popup or
// the keyboard command) are not affected.
export function mayAutoSubmitForm(
    passwordlessLogin: boolean,
    isMatchedLoginRequest: boolean
): boolean {
    return isMatchedLoginRequest || !passwordlessLogin;
}
