import { describe, expect, it } from "vitest";
import { RequestLimiter, SUPPRESSION_MS } from "../../background/passkeys/limits";

describe("RequestLimiter (9.5, SI-22)", () => {
    it("allows 6 begins per tab in 10 s and refuses the 7th; the window slides", () => {
        const l = new RequestLimiter();
        for (let i = 0; i < 6; i++) expect(l.allowBegin(1, "https://a.example", 1000 + i)).toBe(true);
        expect(l.allowBegin(1, "https://b.example", 1010)).toBe(false);
        expect(l.allowBegin(1, "https://b.example", 11_001)).toBe(true);
    });

    it("allows 20 begins per origin in a minute across tabs", () => {
        const l = new RequestLimiter();
        for (let i = 0; i < 20; i++) expect(l.allowBegin(i, "https://a.example", 1000)).toBe(true);
        expect(l.allowBegin(99, "https://a.example", 1000)).toBe(false);
    });

    it("9.5: three cancels or closes for one origin within a minute suppresses that origin for 5 minutes", () => {
        const l = new RequestLimiter();
        l.noteDecline("https://a.example", 0);
        l.noteDecline("https://a.example", 1000);
        expect(l.isSuppressed("https://a.example", 2000)).toBe(false);
        l.noteDecline("https://a.example", 2000);
        expect(l.isSuppressed("https://a.example", 3000)).toBe(true);
        expect(l.isSuppressed("https://a.example", 2000 + SUPPRESSION_MS + 1)).toBe(false);
        expect(l.isSuppressed("https://b.example", 3000)).toBe(false);
    });

    it("9.5: declines spread over more than a minute do not suppress", () => {
        const l = new RequestLimiter();
        l.noteDecline("https://a.example", 0);
        l.noteDecline("https://a.example", 30_000);
        l.noteDecline("https://a.example", 90_000);
        expect(l.isSuppressed("https://a.example", 90_001)).toBe(false);
    });
});
