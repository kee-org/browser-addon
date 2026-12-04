import { describe, expect, it } from "vitest";
import { flowMatchesFirst } from "../popup/flowMatchOrder";

describe("flowMatchesFirst", () => {
    it("lists flow matches before the rest and keeps the order within each group", () => {
        const entries = [
            { id: "a" },
            { id: "b", isFlowMatch: true },
            { id: "c", isFlowMatch: false },
            { id: "d", isFlowMatch: true },
            { id: "e" }
        ];
        expect(flowMatchesFirst(entries).map(e => e.id)).toEqual(["b", "d", "a", "c", "e"]);
    });

    it("leaves the list unchanged when there is no flow match", () => {
        const entries = [{ id: "x" }, { id: "y", isFlowMatch: false }];
        expect(flowMatchesFirst(entries).map(e => e.id)).toEqual(["x", "y"]);
    });

    it("returns an empty list for no entries", () => {
        expect(flowMatchesFirst([])).toEqual([]);
    });
});
