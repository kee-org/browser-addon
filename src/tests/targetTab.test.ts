import { describe, expect, it } from "vitest";
import { chooseNormalWindowId } from "../popup/targetTab";

describe("chooseNormalWindowId", () => {
    it("prefers the opener's window when it is normal", () => {
        expect(chooseNormalWindowId({ id: 1, type: "normal" }, { id: 2, type: "normal" })).toBe(1);
    });
    it("uses the last focused normal window when the opener's is not normal or unknown", () => {
        expect(chooseNormalWindowId({ id: 1, type: "popup" }, { id: 2, type: "normal" })).toBe(2);
        expect(chooseNormalWindowId(undefined, { id: 2, type: "normal" })).toBe(2);
    });
    it("is undefined when there is no normal window", () => {
        expect(chooseNormalWindowId({ id: 1, type: "popup" }, { id: 2, type: "popup" })).toBeUndefined();
        expect(chooseNormalWindowId(undefined, undefined)).toBeUndefined();
        expect(chooseNormalWindowId({ type: "normal" }, undefined)).toBeUndefined();
    });
});
