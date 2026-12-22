import { describe, expect, it } from "vitest";
import { DISPLAY_LIMIT, isUnsafeCodePoint, sanitiseForDisplay } from "../../common/displaySanitise";

// One test file for the shared sanitiser (src/common/displaySanitise.ts), used by the background's consent
// context builder and by the dialogs. The background cases (formerly dialogContext.test.ts) are kept below.
const cp = (code: number) => String.fromCodePoint(code);

describe("background copy of the sanitiser (F-19, 11.2, merged from dialogContext)", () => {
    it("removes bidi embedding, override and isolate controls and C0/C1 controls", () => {
        expect(sanitiseForDisplay("pay‮pal.example")).toBe("paypal.example");
        expect(sanitiseForDisplay("a⁦b⁩c‎d‏e؜f")).toBe("abcdef");
        expect(sanitiseForDisplay("x\u0000y\u001Fz\u007Fw\u009Fq")).toBe("xyzwq");
    });

    it("truncates to 64 characters, counting code points", () => {
        expect(sanitiseForDisplay("a".repeat(100))).toHaveLength(64);
        expect(Array.from(sanitiseForDisplay("😀".repeat(70)))).toHaveLength(64);
    });

    it("returns an empty string for non-strings", () => {
        expect(sanitiseForDisplay(42)).toBe("");
        expect(sanitiseForDisplay(undefined)).toBe("");
    });
});

describe("sanitiseForDisplay (SI-9, F-19, 11.2)", () => {
    it("the display limit is 64 characters", () => {
        expect(DISPLAY_LIMIT).toBe(64);
    });

    it("F-19: strips every bidi embedding, override and isolate control", () => {
        const controls = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c];
        for (const code of controls) {
            expect(sanitiseForDisplay(`a${cp(code)}b`), `U+${code.toString(16)}`).toBe("ab");
        }
    });

    it("keeps the characters next to the stripped ranges", () => {
        // U+202F, U+2065, U+206A, U+200D, U+061B, U+00A0 and U+009F-adjacent U+00A0 are not in the list.
        const kept = [0x202f, 0x2065, 0x206a, 0x200d, 0x061b, 0x00a0];
        for (const code of kept) {
            expect(sanitiseForDisplay(`a${cp(code)}b`), `U+${code.toString(16)}`).toBe(`a${cp(code)}b`);
        }
    });

    it("strips C0 and C1 controls, including DEL and CSI", () => {
        expect(sanitiseForDisplay("x\u0000y\u001Fz\u007Fw\u009Fq")).toBe("xyzwq");
        expect(sanitiseForDisplay("a\u0080b\u009Bc")).toBe("abc");
    });

    it("removes line breaks and tabs so a value stays on one line", () => {
        expect(sanitiseForDisplay("a\r\nb\tc")).toBe("abc");
    });

    it("removes the escape character, leaving printable text", () => {
        expect(sanitiseForDisplay("\u001b[2J\u001b[31mred")).toBe("[2J[31mred");
    });

    it("hostile: a right-to-left override cannot reverse a domain", () => {
        expect(sanitiseForDisplay("evil‮.moc.elpyap")).toBe("evil.moc.elpyap");
        expect(sanitiseForDisplay("pay‮pal.example")).toBe("paypal.example");
    });

    it("hostile: nested isolates and overrides are all removed", () => {
        expect(sanitiseForDisplay("⁧‫⁦x⁩‬⁩")).toBe("x");
    });

    it("hostile: text that looks like markup is kept as plain text", () => {
        expect(sanitiseForDisplay("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
    });

    it("truncates to 64 characters", () => {
        expect(sanitiseForDisplay("a".repeat(100))).toHaveLength(64);
    });

    it("counts code points, not UTF-16 units, when truncating", () => {
        expect(Array.from(sanitiseForDisplay("\u{1F600}".repeat(70)))).toHaveLength(64);
    });

    it("removes unsafe characters before truncating", () => {
        expect(sanitiseForDisplay("‮".repeat(10) + "a".repeat(70))).toBe("a".repeat(64));
    });

    it("honours an explicit limit", () => {
        expect(sanitiseForDisplay("abcdef", 3)).toBe("abc");
    });

    it("returns an empty string for non-strings and empty input", () => {
        expect(sanitiseForDisplay(undefined)).toBe("");
        expect(sanitiseForDisplay(42)).toBe("");
        expect(sanitiseForDisplay({ toString: () => "x" })).toBe("");
        expect(sanitiseForDisplay("")).toBe("");
    });

    it("keeps ordinary Unicode letters and emoji", () => {
        expect(sanitiseForDisplay("Zoë Ünïcode \u{1F511}")).toBe("Zoë Ünïcode \u{1F511}");
    });
});

describe("isUnsafeCodePoint", () => {
    it("matches the stripped ranges exactly at their edges", () => {
        expect(isUnsafeCodePoint(0x1f)).toBe(true);
        expect(isUnsafeCodePoint(0x20)).toBe(false);
        expect(isUnsafeCodePoint(0x7e)).toBe(false);
        expect(isUnsafeCodePoint(0x7f)).toBe(true);
        expect(isUnsafeCodePoint(0x9f)).toBe(true);
        expect(isUnsafeCodePoint(0xa0)).toBe(false);
        expect(isUnsafeCodePoint(0x2069)).toBe(true);
        expect(isUnsafeCodePoint(0x206a)).toBe(false);
    });
});
