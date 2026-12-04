import { describe, expect, it } from "vitest";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";

// An entry whose fields carry the given steps, in order. undefined means the field has no step.
function entryWithSteps(steps: (number | undefined)[]) {
    return new Entry({
        title: "Multi",
        fields: steps.map(
            (step, i) => new Field({ name: `f${i}`, type: "text", value: "v", step })
        )
    });
}

describe("Entry.stepGroups", () => {
    it("is empty when every field has the same positive step", () => {
        expect(Entry.stepGroups(entryWithSteps([2, 2]))).toEqual([]);
    });

    it("is empty when every field is on page 1", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 1, 1]))).toEqual([]);
    });

    it("is empty for a single positive page with unassigned fields", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 1, 0]))).toEqual([]);
    });

    it("groups fields by step in ascending order", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 2, 3]))).toEqual([
            { step: 1, fieldIndexes: [0] },
            { step: 2, fieldIndexes: [1] },
            { step: 3, fieldIndexes: [2] }
        ]);
    });

    it("sorts numbered steps even when the fields are not in step order", () => {
        expect(Entry.stepGroups(entryWithSteps([2, 1, 2]))).toEqual([
            { step: 1, fieldIndexes: [1] },
            { step: 2, fieldIndexes: [0, 2] }
        ]);
    });

    it("puts fields with a step of 0 or less in the unassigned group", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 2, 0]))).toEqual([
            { step: 1, fieldIndexes: [0] },
            { step: 2, fieldIndexes: [1] },
            { step: "unassigned", fieldIndexes: [2] }
        ]);
        expect(Entry.stepGroups(entryWithSteps([1, 2, -4]))).toHaveLength(3);
    });

    it("puts fields without a step in the unassigned group", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 2, undefined]))).toEqual([
            { step: 1, fieldIndexes: [0] },
            { step: 2, fieldIndexes: [1] },
            { step: "unassigned", fieldIndexes: [2] }
        ]);
    });

    it("puts fields with a step that is not a whole number in the unassigned group", () => {
        expect(Entry.stepGroups(entryWithSteps([1, 2, 1.5]))).toEqual([
            { step: 1, fieldIndexes: [0] },
            { step: 2, fieldIndexes: [1] },
            { step: "unassigned", fieldIndexes: [2] }
        ]);
    });

    it("does not count unassigned fields as a second step", () => {
        expect(Entry.stepGroups(entryWithSteps([2, undefined, 2]))).toEqual([]);
    });
});

describe("Entry.isMultiStep and Entry.stepCount", () => {
    it("a single-step entry is not multi-step and has no numbered steps", () => {
        const entry = entryWithSteps([1, undefined]);
        expect(Entry.isMultiStep(entry)).toBe(false);
        expect(Entry.stepCount(entry)).toBe(0);
    });

    it("an entry with no fields is not multi-step", () => {
        expect(Entry.isMultiStep(entryWithSteps([]))).toBe(false);
        expect(Entry.stepCount(entryWithSteps([]))).toBe(0);
    });

    it("counts only the numbered steps, not the unassigned group", () => {
        const entry = entryWithSteps([1, 2, 0]);
        expect(Entry.isMultiStep(entry)).toBe(true);
        expect(Entry.stepCount(entry)).toBe(2);
    });

    it("counts three numbered steps", () => {
        const entry = entryWithSteps([1, 2, 3]);
        expect(Entry.isMultiStep(entry)).toBe(true);
        expect(Entry.stepCount(entry)).toBe(3);
    });
});

describe("Entry.fieldsForStep", () => {
    // Indexes: 0 and 2 are step 1, 1 is step 2, 3 is unassigned.
    const entry = entryWithSteps([1, 2, 1, 0]);
    const names = (fields: Field[]) => fields.map(f => f.name);

    it("returns the fields of a numbered step plus the unassigned fields, in the entry's order", () => {
        expect(names(Entry.fieldsForStep(entry, 1))).toEqual(["f0", "f2", "f3"]);
        expect(names(Entry.fieldsForStep(entry, 2))).toEqual(["f1", "f3"]);
    });

    it("returns every field for 'all' and for no step", () => {
        expect(Entry.fieldsForStep(entry, "all")).toBe(entry.fields);
        expect(Entry.fieldsForStep(entry, undefined)).toBe(entry.fields);
    });

    it("returns every field for an unknown step number", () => {
        expect(Entry.fieldsForStep(entry, 9)).toBe(entry.fields);
    });

    it("returns every field for a single-step entry", () => {
        const single = entryWithSteps([1, 1]);
        expect(Entry.fieldsForStep(single, 2)).toBe(single.fields);
    });

    it("keeps the unassigned fields in a numbered step when there are no others", () => {
        const noUnassigned = entryWithSteps([1, 2]);
        expect(names(Entry.fieldsForStep(noUnassigned, 2))).toEqual(["f1"]);
    });
});
