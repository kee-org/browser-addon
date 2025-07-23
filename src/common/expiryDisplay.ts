// Display text for entry expiry: the chip on a row, the full date in a tooltip, and the exact date in
// the expanded view. The status itself comes from common/expiry.ts.
import { $STR, $STRF } from "~/common/DollarPolyfills";
import type { ExpiryStatus } from "./expiry";

export interface ExpiryChip {
    text: string;
    // The Vuetify colour name for the chip (error for expired, warning for expiring soon).
    severity: "error" | "warning";
}

// The chip for a status, or null when there is nothing to report (no expiry, or more than the
// reminder window away).
export function expiryChip(status: ExpiryStatus): ExpiryChip | null {
    if (status.state === "expired") {
        return { text: $STR("expiry_chip_expired"), severity: "error" };
    }
    if (status.state === "soon") {
        if (status.daysFromNow <= 0) return { text: $STR("expiry_chip_today"), severity: "warning" };
        if (status.daysFromNow === 1) {
            return { text: $STR("expiry_chip_tomorrow"), severity: "warning" };
        }
        return {
            text: $STRF("expiry_chip_days", [String(status.daysFromNow)]),
            severity: "warning"
        };
    }
    return null;
}

// The local calendar date of an expiry time, for example "Thursday, 31 December 2026".
export function localExpiryDate(expiryTime: string): string {
    return new Date(expiryTime).toLocaleDateString(undefined, { dateStyle: "full" });
}

// The local date and time, for the exact expiry in the expanded view.
export function localExpiryDateTime(expiryTime: string): string {
    return new Date(expiryTime).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short"
    });
}

// The tooltip on the chip: the full local date.
export function expiryTooltip(expiryTime: string): string {
    return $STRF("expiry_tooltip", [localExpiryDate(expiryTime)]);
}

// The expanded view's line for the exact expiry.
export function expiryExactText(expiryTime: string, now: number = Date.now()): string {
    const expired = new Date(expiryTime).getTime() <= now;
    return $STRF(expired ? "expiry_exact_expired" : "expiry_exact", [localExpiryDateTime(expiryTime)]);
}
