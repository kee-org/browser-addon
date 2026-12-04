import { describe, expect, it } from "vitest";
import { fieldStepNumber, matchedStepMarker } from "../popup/stepMarker";

describe("matchedStepMarker", () => {
    it("returns the step and total for a matched step of a multi-step entry", () => {
        expect(matchedStepMarker({ matchedStep: 2, stepTotal: 3 })).toEqual({ step: 2, total: 3 });
    });

    it("returns null when the entry matched as a whole", () => {
        expect(matchedStepMarker({ matchedStep: "all", stepTotal: 3 })).toBeNull();
        expect(matchedStepMarker({ matchedStep: undefined, stepTotal: 3 })).toBeNull();
    });

    it("returns null for a single-step entry", () => {
        expect(matchedStepMarker({ matchedStep: 1, stepTotal: 0 })).toBeNull();
        expect(matchedStepMarker({ matchedStep: 1, stepTotal: 1 })).toBeNull();
        expect(matchedStepMarker({ matchedStep: 1, stepTotal: undefined })).toBeNull();
    });

    it("returns null for step numbers that are not positive whole numbers", () => {
        expect(matchedStepMarker({ matchedStep: 0, stepTotal: 3 })).toBeNull();
        expect(matchedStepMarker({ matchedStep: -1, stepTotal: 3 })).toBeNull();
        expect(matchedStepMarker({ matchedStep: 1.5, stepTotal: 3 })).toBeNull();
    });

    it("returns null when there is no summary", () => {
        expect(matchedStepMarker(null)).toBeNull();
        expect(matchedStepMarker(undefined)).toBeNull();
    });
});

describe("fieldStepNumber", () => {
    it("returns a positive whole step", () => {
        expect(fieldStepNumber({ step: 1 })).toBe(1);
        expect(fieldStepNumber({ step: 3 })).toBe(3);
    });

    it("returns null for unassigned or invalid steps", () => {
        expect(fieldStepNumber({})).toBeNull();
        expect(fieldStepNumber({ step: undefined })).toBeNull();
        expect(fieldStepNumber({ step: 0 })).toBeNull();
        expect(fieldStepNumber({ step: -2 })).toBeNull();
        expect(fieldStepNumber({ step: 2.5 })).toBeNull();
        expect(fieldStepNumber(null)).toBeNull();
    });
});
