import { describe, expect, it } from "vitest";
import { matchedEntriesBadgeText } from "../background/actionBadge";

describe("matchedEntriesBadgeText", () => {
    it("is empty when nothing matched", () => {
        expect(matchedEntriesBadgeText(0)).toBe("");
        expect(matchedEntriesBadgeText(undefined)).toBe("");
        expect(matchedEntriesBadgeText(-1)).toBe("");
    });

    it("shows the count", () => {
        expect(matchedEntriesBadgeText(1)).toBe("1");
        expect(matchedEntriesBadgeText(99)).toBe("99");
    });

    it("caps large counts so they fit the badge", () => {
        expect(matchedEntriesBadgeText(100)).toBe("99+");
    });
});
