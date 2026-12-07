import { describe, expect, it } from "vitest";
import { Field } from "../common/model/Field";
import {
    hasMarkedFields,
    isRemovableField,
    markFieldForRemoval,
    removeMarkedFields
} from "../popup/fieldRemoval";

function editorFields(): Field[] {
    return [
        new Field({ uuid: "user", type: "text", name: "Username", value: "alice" }),
        new Field({ uuid: "pass", type: "password", name: "Password", value: "secret" }),
        new Field({ uuid: "recovery", type: "password", name: "Recovery", value: "r-1" }),
        new Field({ uuid: "pin", type: "text", name: "PIN", value: "1234" })
    ];
}

describe("J(b): field removal with undo", () => {
    it("J(b): marking a field keeps it in the list until the save", () => {
        const marked = markFieldForRemoval(editorFields(), "recovery", true);
        expect(marked.map(f => f.uuid)).toEqual(["user", "pass", "recovery", "pin"]);
        expect(marked.find(f => f.uuid === "recovery")!.markedForRemoval).toBe(true);
        expect(hasMarkedFields(marked)).toBe(true);
    });

    it("J(b): undo restores the field with its value and position unchanged", () => {
        const original = editorFields();
        const marked = markFieldForRemoval(original, "recovery", true);
        const restored = markFieldForRemoval(marked, "recovery", false);
        expect(restored.map(f => f.uuid)).toEqual(original.map(f => f.uuid));
        const field = restored.find(f => f.uuid === "recovery")!;
        expect(field.value).toBe("r-1");
        expect(field.name).toBe("Recovery");
        expect(field.markedForRemoval).toBeUndefined();
        expect(hasMarkedFields(restored)).toBe(false);
    });

    it("J(b): applying the removal drops only the marked fields and keeps the order", () => {
        const marked = markFieldForRemoval(
            markFieldForRemoval(editorFields(), "recovery", true),
            "pin",
            true
        );
        const remaining = removeMarkedFields(marked);
        expect(remaining.map(f => f.uuid)).toEqual(["user", "pass"]);
    });

    it("J(b): a marked field that is undone is kept by the removal", () => {
        const marked = markFieldForRemoval(editorFields(), "pin", true);
        const undone = markFieldForRemoval(marked, "pin", false);
        expect(removeMarkedFields(undone).map(f => f.uuid)).toEqual(["user", "pass", "recovery", "pin"]);
    });

    it("J(b): the username and password cannot be marked or removed", () => {
        const fields = editorFields();
        expect(isRemovableField(fields, { uuid: "user" })).toBe(false);
        expect(isRemovableField(fields, { uuid: "pass" })).toBe(false);
        expect(isRemovableField(fields, { uuid: "recovery" })).toBe(true);

        const attempted = markFieldForRemoval(
            markFieldForRemoval(fields, "user", true),
            "pass",
            true
        );
        expect(attempted.find(f => f.uuid === "user")!.markedForRemoval).toBeUndefined();
        expect(attempted.find(f => f.uuid === "pass")!.markedForRemoval).toBeUndefined();
        expect(hasMarkedFields(attempted)).toBe(false);
        expect(removeMarkedFields(attempted).map(f => f.uuid)).toEqual(["user", "pass", "recovery", "pin"]);
    });

    it("J(b): a mark set on a protected field in stored state is ignored on save", () => {
        const fields = editorFields();
        fields[0] = new Field({ ...fields[0], markedForRemoval: true });
        expect(removeMarkedFields(fields).map(f => f.uuid)).toContain("user");
    });

    it("J(b): marking an unknown uuid changes nothing", () => {
        const fields = editorFields();
        expect(markFieldForRemoval(fields, "nope", true).map(f => f.markedForRemoval)).toEqual([
            undefined, undefined, undefined, undefined
        ]);
    });
});
