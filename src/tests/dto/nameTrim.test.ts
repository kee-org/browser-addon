import { describe, expect, it } from "vitest";
import { Field } from "../../common/model/Field";
import { Locator } from "../../common/model/Locator";

// Page labels carry the whitespace of the markup. v2 writes trim them; v1 writes must stay exactly
// as the released add-on sends them.
function pageField(name: string) {
    return new Field({
        name,
        type: "text",
        value: "answer",
        locators: [new Locator({ id: "q", name: "q", type: "text" })]
    });
}

describe("page-label names on write", () => {
    it("v2 trims the name of an ordinary field", () => {
        expect(Field.toKPRPCFieldDTO2(pageField("Security question \n"), "other").name).toBe(
            "Security question"
        );
        expect(Field.toKPRPCFieldDTO2(pageField("  Memorable word"), "other").name).toBe("Memorable word");
    });

    it("v2 keeps inner whitespace and an already clean name", () => {
        expect(Field.toKPRPCFieldDTO2(pageField("Mother's maiden name"), "other").name).toBe(
            "Mother's maiden name"
        );
    });

    it("v2 still sends a null name for the username and password roles", () => {
        expect(Field.toKPRPCFieldDTO2(pageField("Email "), "username").name).toBeNull();
        expect(Field.toKPRPCFieldDTO2(pageField("Password "), "password").name).toBeNull();
    });

    it("v2 copes with a missing name", () => {
        expect(() => Field.toKPRPCFieldDTO2(pageField(undefined), "other")).not.toThrow();
    });

    it("v1 sends the name untouched, whitespace included", () => {
        expect(Field.toKPRPCFieldDTO(pageField("Security question \n"), false).displayName).toBe(
            "Security question \n"
        );
        expect(Field.toKPRPCFieldDTO(pageField("Password "), false).displayName).toBe("Password ");
    });
});
