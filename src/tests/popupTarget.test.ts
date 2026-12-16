import { describe, expect, it } from "vitest";
import { checkFillTarget } from "../background/popupTarget";

describe("checkFillTarget", () => {
    const port = {};
    const given = { tabId: 4, frameId: 2, pagePort: port };

    it("allows the very same page port in the given frame", () => {
        expect(checkFillTarget(given, 2, port)).toEqual({ ok: true });
    });

    it("refuses a new page port in that frame (navigation or reload)", () => {
        const r = checkFillTarget(given, 2, {});
        expect(r.ok).toBe(false);
    });

    it("refuses when the page has gone", () => {
        expect(checkFillTarget(given, 2, undefined).ok).toBe(false);
    });

    it("refuses another frame than the one given, treating a missing frame id as 0", () => {
        expect(checkFillTarget(given, 0, port).ok).toBe(false);
        expect(checkFillTarget(given, undefined, port).ok).toBe(false);
        expect(checkFillTarget({ ...given, frameId: 0 }, undefined, port)).toEqual({ ok: true });
    });

    it("refuses when the popup was given nothing", () => {
        expect(checkFillTarget(undefined, 0, port).ok).toBe(false);
    });
});
