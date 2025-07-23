import { $STR, $STRF } from "./DollarPolyfills";

// Text for the data-breach warning on an entry, or "" when there is no warning to show (the status
// is undefined or false). A count is mentioned only when it is known and at least one. The wording
// has a separate message for exactly one occurrence, so no plural form is needed. The count uses the
// browser's own number formatting.
export function passwordLeakWarning(leaked?: boolean, count?: number): string {
    if (leaked !== true) return "";
    if (count === 1) return $STR("password_leaked_warning_count_once");
    if (typeof count === "number" && count > 1) {
        return $STRF("password_leaked_warning_count", [count.toLocaleString()]);
    }
    return $STR("password_leaked_warning");
}

// The longer sentence shown in an entry's expanded details. Same condition as passwordLeakWarning.
export function passwordLeakDetail(leaked?: boolean, count?: number): string {
    const warning = passwordLeakWarning(leaked, count);
    if (!warning) return "";
    return $STRF("password_leaked_detail", [warning]);
}
