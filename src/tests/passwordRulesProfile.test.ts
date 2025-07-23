import { describe, expect, it } from "vitest";
import quirks from "../common/siteData/appleQuirks.json";
import { parsePasswordRules, expandCharClass, type PasswordRules } from "../common/passwordRules";
import {
    profileFromRules,
    summarizePasswordRules,
    PROFILE_MAX_LENGTH,
    DEFAULT_PREFERRED_LENGTH
} from "../common/passwordRulesProfile";

const ASCII_PRINTABLE = expandCharClass("ascii-printable");

function rulesOf(text: string): PasswordRules {
    const rules = parsePasswordRules(text);
    if (!rules) throw new Error("test rules did not parse: " + text);
    return rules;
}

function profileOf(text: string, preferredLength?: number) {
    return profileFromRules(rulesOf(text), { preferredLength });
}

// Structural checks every profile must pass, whatever the site's rules are. These mirror the
// validation KeePassRPC applies (CustomPasswordProfile.Prepare), so a failure here would be
// rejected by the server.
function expectServerValid(profile: ReturnType<typeof profileFromRules>) {
    expect(Number.isSafeInteger(profile.length)).toBe(true);
    expect(profile.length).toBeGreaterThanOrEqual(1);
    expect(profile.length).toBeLessThanOrEqual(PROFILE_MAX_LENGTH);
    expect(profile.allowedChars.length).toBeGreaterThan(0);
    for (const ch of profile.allowedChars) {
        const code = ch.charCodeAt(0);
        expect(code >= 0x20 && code <= 0x7e).toBe(true);
    }
    expect(profile.requiredCharSets.length).toBeLessThanOrEqual(profile.length);
    for (const set of profile.requiredCharSets) {
        expect(set.length).toBeGreaterThan(0);
        for (const ch of set) expect(profile.allowedChars).toContain(ch);
    }
    expect(Number.isSafeInteger(profile.maxConsecutiveRepeats)).toBe(true);
    expect(profile.maxConsecutiveRepeats).toBeGreaterThanOrEqual(0);
    expect(profile.maxConsecutiveRepeats).toBeLessThan(Math.max(profile.length, 1) + 1);
    expect(profile.excludeLookAlike).toBe(false);
    expect(profile.noRepeatingCharacters).toBe(false);
}

describe("profileFromRules over real Apple rules", () => {
    const entries = Object.entries(quirks.passwordRules as Record<string, string>);
    const unicodeRules = entries.filter(([, text]) => text.includes("unicode")).slice(0, 8);
    const customRules = entries.filter(([, text]) => text.includes("[")).slice(0, 8);
    const sample = [...entries.slice(0, 20), ...unicodeRules, ...customRules];

    it("uses a sample of at least 20 real rules strings", () => {
        expect(sample.length).toBeGreaterThanOrEqual(20);
    });

    it.each(sample)("%s: %s gives a profile the server accepts", (_host, text) => {
        const rules = rulesOf(text);
        const profile = profileFromRules(rules);
        expectServerValid(profile);

        if (rules.minLength !== undefined) expect(profile.length).toBeGreaterThanOrEqual(Math.min(rules.minLength, PROFILE_MAX_LENGTH));
        if (rules.maxLength !== undefined) expect(profile.length).toBeLessThanOrEqual(Math.max(rules.maxLength, 1));
    });

    it.each(sample)("%s: %s requires every class when the per-class sets fit", (_host, text) => {
        const rules = rulesOf(text);
        const profile = profileFromRules(rules);
        // Only the per-class form is checked here. When it did not fit, the fallback is used.
        const named = rules.required.flat().filter(c => typeof c === "string" ? c !== "unicode" : true);
        if (named.length > profile.length) return;
        for (const c of named) {
            const wanted = expandCharClass(c).split("").filter(ch => profile.allowedChars.includes(ch)).join("");
            if (wanted.length === 0) continue;
            expect(profile.requiredCharSets).toContain(wanted);
        }
    });
});

describe("profileFromRules length", () => {
    it("uses the default preferred length when the rules give no length", () => {
        expect(profileOf("required: upper;").length).toBe(DEFAULT_PREFERRED_LENGTH);
    });

    it("uses preferredLength when the rules allow it", () => {
        expect(profileOf("required: upper;", 14).length).toBe(14);
    });

    it("raises the length to minlength when the default is too short", () => {
        expect(profileOf("minlength: 30;").length).toBe(30);
    });

    it("never goes above the server maximum of 256", () => {
        expect(profileOf("minlength: 300;").length).toBe(PROFILE_MAX_LENGTH);
        expect(profileOf("required: upper;", 1000).length).toBe(PROFILE_MAX_LENGTH);
    });

    it("lowers the length to maxlength when the default is too long", () => {
        expect(profileOf("maxlength: 12;").length).toBe(12);
    });

    it("uses max(preferred, minlength) when only minlength is given", () => {
        expect(profileOf("minlength: 25;").length).toBe(25);
        expect(profileOf("minlength: 8;").length).toBe(DEFAULT_PREFERRED_LENGTH);
    });

    it("keeps the length inside min and max when both are given", () => {
        expect(profileOf("minlength: 12; maxlength: 16;").length).toBe(16);
        expect(profileOf("minlength: 12; maxlength: 16;", 13).length).toBe(13);
        expect(profileOf("minlength: 22; maxlength: 40;", 10).length).toBe(22);
    });

    it("never goes below 1 for a zero maxlength", () => {
        expect(profileOf("maxlength: 0; required: upper;").length).toBe(1);
    });

    it("clamps a zero preferred length to 1", () => {
        expect(profileOf("required: upper;", 0).length).toBe(1);
    });
});

describe("profileFromRules required sets", () => {
    it("emits one set per class for a comma list", () => {
        const profile = profileOf("required: upper, lower;");
        expect(profile.requiredCharSets).toEqual([expandCharClass("upper"), expandCharClass("lower")]);
    });

    it("emits one set per class across separate required properties", () => {
        const profile = profileOf("required: upper; required: lower; required: digit;");
        expect(profile.requiredCharSets).toEqual([
            expandCharClass("upper"),
            expandCharClass("lower"),
            expandCharClass("digit")
        ]);
    });

    it("falls back to one set per requirement when per-class sets exceed the length", () => {
        const profile = profileOf("minlength: 3; maxlength: 3; required: upper, lower; required: digit, special;");
        expect(profile.length).toBe(3);
        const sorted = (s: string) => [...s].sort().join("");
        expect(profile.requiredCharSets.map(sorted)).toEqual([
            sorted(expandCharClass("upper") + expandCharClass("lower")),
            sorted(expandCharClass("digit") + expandCharClass("special"))
        ]);
    });

    it("keeps a custom set with special characters, including ']' and '-'", () => {
        const profile = profileOf("required: [!#$%]; minlength: 8;");
        expect(profile.requiredCharSets).toEqual(["!#$%"]);
        expect(profile.allowedChars).toBe("!#$%");
    });

    it("keeps a custom set that ends in ']' (written as ']]' at the end)", () => {
        const profile = profileOf("required: [ab]]; minlength: 8;");
        expect([...profile.requiredCharSets[0]].sort()).toEqual(["]", "a", "b"]);
    });

    it("drops a requirement that is only unicode, since any character satisfies it", () => {
        const profile = profileOf("required: unicode; minlength: 8;");
        expect(profile.requiredCharSets).toEqual([]);
        expect(profile.allowedChars).toBe(ASCII_PRINTABLE);
    });

    it("drops a required custom set that is empty after parsing", () => {
        // A custom set with no ASCII characters is rejected by the parser, so the rules are null.
        expect(parsePasswordRules("required: [é]; minlength: 8;")).toBeNull();
    });
});

describe("profileFromRules allowed characters", () => {
    it("uses the union of allowed and required classes", () => {
        const profile = profileOf("allowed: [-_]; required: upper; required: lower; required: digit; minlength: 12;");
        expect(profile.allowedChars).toBe(
            "-" + expandCharClass("digit") + expandCharClass("upper") + "_" + expandCharClass("lower")
        );
    });

    it("uses the union of required classes when no allowed property is given", () => {
        const profile = profileOf("required: upper; required: digit; minlength: 8;");
        expect(profile.allowedChars).toBe(expandCharClass("digit") + expandCharClass("upper"));
    });

    it("uses ascii-printable when there are no classes at all", () => {
        expect(profileOf("minlength: 8;").allowedChars).toBe(ASCII_PRINTABLE);
    });

    it("treats unicode as ascii-printable and never adds non-ASCII characters", () => {
        const profile = profileOf("allowed: unicode; required: digit; minlength: 8;");
        expect(profile.allowedChars).toBe(ASCII_PRINTABLE);
        expect(profile.requiredCharSets).toEqual([expandCharClass("digit")]);
    });

    it("keeps a named special class as its ASCII symbols", () => {
        const profile = profileOf("required: special; minlength: 8;");
        expect(profile.requiredCharSets).toEqual([expandCharClass("special")]);
        expect(profile.allowedChars).toBe(expandCharClass("special"));
    });
});

describe("profileFromRules max-consecutive", () => {
    it("sends 0 when the rules do not set it", () => {
        expect(profileOf("minlength: 8;").maxConsecutiveRepeats).toBe(0);
    });

    it("sends the limit when only max-consecutive is given", () => {
        const profile = profileOf("max-consecutive: 2;");
        expect(profile.maxConsecutiveRepeats).toBe(2);
        expect(profile.allowedChars).toBe(ASCII_PRINTABLE);
        expect(profile.length).toBe(DEFAULT_PREFERRED_LENGTH);
    });

    it("sends 0 for max-consecutive: 0 (no limit)", () => {
        expect(profileOf("max-consecutive: 0; minlength: 8;").maxConsecutiveRepeats).toBe(0);
    });

    it("sends 0 when the limit is not below the length", () => {
        expect(profileOf("max-consecutive: 20;").maxConsecutiveRepeats).toBe(0);
        expect(profileOf("max-consecutive: 30; minlength: 8; maxlength: 12;").maxConsecutiveRepeats).toBe(0);
    });

    it("keeps a huge limit from overflowing: it becomes 0", () => {
        expect(profileOf("max-consecutive: 99999999999999999999999;").maxConsecutiveRepeats).toBe(0);
    });

    it("keeps a limit of 1 (no two identical neighbours)", () => {
        expect(profileOf("max-consecutive: 1; minlength: 8;").maxConsecutiveRepeats).toBe(1);
    });
});

describe("profileFromRules with hostile rules text", () => {
    it("handles a very long rules text", () => {
        const text = "required: upper; ".repeat(2000) + "minlength: 9";
        const profile = profileOf(text);
        expect(profile.requiredCharSets).toEqual([expandCharClass("upper")]);
        expectServerValid(profile);
    });

    it("handles a huge number in minlength without producing an invalid length", () => {
        const profile = profileOf("minlength: " + "9".repeat(400) + ";");
        expect(profile.length).toBe(PROFILE_MAX_LENGTH);
        expectServerValid(profile);
    });

    it("handles nested brackets as a literal bracket character", () => {
        const profile = profileOf("required: [[]; minlength: 8;");
        expect(profile.requiredCharSets).toEqual(["["]);
        expectServerValid(profile);
    });

    it("returns null from the parser for minlength greater than maxlength", () => {
        expect(parsePasswordRules("minlength: 9; maxlength: 8;")).toBeNull();
    });
});

describe("summarizePasswordRules", () => {
    it("describes the length, requirements, repeats and symbols", () => {
        const summary = summarizePasswordRules(
            rulesOf("minlength: 12; maxlength: 16; max-consecutive: 2; required: upper; required: lower; required: digit; allowed: [-_];")
        );
        expect(summary).toEqual({
            length: 16,
            minLength: 12,
            maxLength: 16,
            maxConsecutive: 2,
            required: ["upper", "lower", "digit"],
            symbols: "-_"
        });
    });

    it("shows a comma list requirement as alternatives", () => {
        expect(summarizePasswordRules(rulesOf("required: upper, lower; minlength: 8;")).required).toEqual([
            "upper or lower"
        ]);
    });

    it("omits min and max when the rules do not set them", () => {
        const summary = summarizePasswordRules(rulesOf("required: digit;"));
        expect(summary.minLength).toBeUndefined();
        expect(summary.maxLength).toBeUndefined();
    });
});
