import type { SubmittedData } from "./SubmittedData";
import type { Field } from "./model/Field";
import { Entry } from "./model/Entry";
import { isMaskedValue } from "./maskedValue";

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
