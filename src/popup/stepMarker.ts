import type { EntrySummary } from "../common/model/EntrySummary";
import type { Field } from "../common/model/Field";

function isPositiveWhole(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) > 0;
}

// The "Step n of m" marker for a matched entry that matched the page as one step of a multi-step
// sign-in. Null for single-step entries and for entries matched as a whole.
export function matchedStepMarker(
    entrySummary: Pick<EntrySummary, "matchedStep" | "stepTotal"> | null | undefined
): { step: number; total: number } | null {
    if (!entrySummary) return null;
    const { matchedStep, stepTotal } = entrySummary;
    if (!isPositiveWhole(matchedStep) || !isPositiveWhole(stepTotal) || stepTotal < 2) return null;
    return { step: matchedStep, total: stepTotal };
}

// The step number a field is assigned to, or null when it has none (or the step is not a positive whole number).
export function fieldStepNumber(field: Pick<Field, "step"> | null | undefined): number | null {
    return isPositiveWhole(field?.step) ? field.step : null;
}
