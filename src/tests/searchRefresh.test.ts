import { describe, expect, it } from "vitest";
import { expandedNeedsDetails, searchNeedsRerun } from "../popup/searchRefresh";

describe("J(a): popup search refresh after a database change", () => {
    it("J(a): reruns the search only when there is a non-empty term", () => {
        expect(searchNeedsRerun("bank")).toBe(true);
        expect(searchNeedsRerun("b")).toBe(true);
        expect(searchNeedsRerun("")).toBe(false);
        expect(searchNeedsRerun(null)).toBe(false);
        expect(searchNeedsRerun(undefined)).toBe(false);
    });

    it("J(a): an expanded entry with no details asks for them again", () => {
        expect(expandedNeedsDetails(true, undefined)).toBe(true);
        expect(expandedNeedsDetails(true, null)).toBe(true);
    });

    it("J(a): an expanded entry that already has details does not ask again", () => {
        expect(expandedNeedsDetails(true, { uuid: "u1" })).toBe(false);
    });

    it("J(a): a collapsed entry never asks for details on a refresh", () => {
        expect(expandedNeedsDetails(false, undefined)).toBe(false);
        expect(expandedNeedsDetails(false, { uuid: "u1" })).toBe(false);
    });
});
