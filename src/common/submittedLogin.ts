import type { SubmittedData } from "./SubmittedData";
import { DEFAULT_USERNAME_FIELD_NAME, Field } from "./model/Field";
import { Locator } from "./model/Locator";
import { Entry } from "./model/Entry";
import { isMaskedValue } from "./maskedValue";
import type { LocatorSummary } from "./signInFlowTypes";

// What to do with a submitted login form:
// - "known": the same username and password already exist in the database, so no save offer.
// - "passwordChanged": no entry is known, but exactly one entry has the same username with a
//   different password, so the offer should update that entry (target).
// - "new": anything else, including a different username with the same password.
// - "ignore": the submitted password is masked placeholder text and must never be offered.
export type SubmittedLoginClassification =
    | { kind: "known" }
    | { kind: "passwordChanged"; target: Entry }
    | { kind: "new" }
    | { kind: "ignore" };

// Field types follow Entry.getUsernameField / Entry.getPasswordField.
export function usernameOf(fields: Field[]): string | undefined {
    return fields.find(f => f.type === "text")?.value;
}

export function passwordOf(fields: Field[]): string | undefined {
    return fields.find(f => f.type === "password")?.value;
}

// Returns a copy of the submitted data with a username from an earlier step of the same sign-in.
// The username field goes first, so the list reads username then password. Empty text fields are
// dropped, because the carried username replaces them. The input is not mutated.
export function withCarriedUsername(
    submitted: SubmittedData,
    carried: { value: string; step: number; site: string; locator?: LocatorSummary }
): SubmittedData {
    const usernameField = new Field({
        name: DEFAULT_USERNAME_FIELD_NAME,
        type: "text",
        value: carried.value,
        locators: [
            new Locator({
                id: carried.locator?.id,
                name: carried.locator?.name,
                type: carried.locator?.type || "text",
                autocompleteValues: carried.locator?.autocomplete
            })
        ]
    });
    const otherFields = submitted.fields.filter(f => !(f.type === "text" && !f.value));
    return {
        ...submitted,
        fields: [usernameField, ...otherFields],
        usernameCarriedFrom: { site: carried.site, step: carried.step }
    };
}

// Stamps sign-in steps onto a submission that merged a username from an earlier step. The carried
// username (the first field) gets usernameStep, and every other field gets currentStep, the step that
// carried the password. Nothing is stamped unless currentStep is later than usernameStep. The input is
// not mutated.
export function withSubmittedSteps(
    submitted: SubmittedData,
    usernameStep: number,
    currentStep: number
): SubmittedData {
    if (!(currentStep > usernameStep)) return { ...submitted, fields: [...submitted.fields] };
    return {
        ...submitted,
        fields: submitted.fields.map(
            (f, i) => new Field({ ...f, step: i === 0 ? usernameStep : currentStep })
        )
    };
}

// Usernames are compared trimmed and case-insensitively. A missing username is the empty string,
// so a form without a username field matches a candidate that has no username either.
export function normalizeUsername(username: string | null | undefined): string {
    return (username ?? "").trim().toLowerCase();
}

// Known limitation: Kee cannot tell a mistyped password on an ordinary login for a known account
// from a real password change, so both are classified "passwordChanged". The offer is only shown
// after an explicit click in the popup, KeePass history keeps the old password, and a corrected
// retry that Kee fills withdraws the offer (see shouldWithdrawPending).
export function classifySubmittedLogin(
    submitted: SubmittedData,
    candidates: Entry[]
): SubmittedLoginClassification {
    const password = passwordOf(submitted.fields);
    // A masked password is never offered as a change either, even when a candidate matches the mask.
    if (isMaskedValue(password)) return { kind: "ignore" };
    if (!password) return { kind: "new" };

    const username = normalizeUsername(usernameOf(submitted.fields));
    const passwordOfCandidate = (candidate: Entry) => Entry.getPasswordField(candidate)?.value;
    const usernameOfCandidate = (candidate: Entry) =>
        normalizeUsername(Entry.getUsernameField(candidate)?.value);

    const known = candidates.some(
        candidate =>
            passwordOfCandidate(candidate) === password &&
            usernameOfCandidate(candidate) === username
    );
    if (known) return { kind: "known" };

    // Without a submitted username there is no way to pick the account to update.
    if (!username) return { kind: "new" };

    const sameAccountOtherPassword = candidates.filter(
        candidate =>
            !!passwordOfCandidate(candidate) &&
            passwordOfCandidate(candidate) !== password &&
            usernameOfCandidate(candidate) === username
    );
    // Several candidates for the same username are ambiguous, so none of them is offered.
    if (sameAccountOtherPassword.length === 1) {
        return { kind: "passwordChanged", target: sameAccountOtherPassword[0] };
    }
    return { kind: "new" };
}
