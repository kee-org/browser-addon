import { describe, expect, it } from "vitest";
import {
    allowedCharSet,
    containsUnicode,
    expandCharClass,
    parsePasswordRules,
    requirementCharSets
} from "../common/passwordRules";

// Rules strings copied from quirks/password-rules.json at apple/password-manager-resources
// commit 2f72ab38f8b252ad0b7698e4440efb9a2710aa9d (see src/common/siteData/appleQuirks.json).
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";

const REAL_RULES: Array<[string, string, object]> = [
    [
        "163.com",
        "minlength: 6; maxlength: 16;",
        { minLength: 6, maxLength: 16, required: [], allowed: [] }
    ],
    [
        "1800flowers.com",
        "minlength: 6; required: lower, upper; required: digit;",
        { minLength: 6, required: [["lower", "upper"], ["digit"]], allowed: [] }
    ],
    [
        "access.service.gov.uk",
        "minlength: 10; required: lower; required: upper; required: digit; required: special;",
        { minLength: 10, required: [["lower"], ["upper"], ["digit"], ["special"]], allowed: [] }
    ],
    [
        "accor.com",
        "minlength: 10; maxlength: 20; required: lower; required: upper; required: digit; required: [!#$%&()*,.:<>?@^{|}];",
        {
            minLength: 10,
            maxLength: 20,
            required: [["lower"], ["upper"], ["digit"], [{ custom: "!#$%&()*,.:<>?@^{|}" }]],
            allowed: []
        }
    ],
    [
        "account.xiaomi.com",
        "minlength: 8; maxlength: 16; required: digit; required: upper,lower;",
        { minLength: 8, maxLength: 16, required: [["digit"], ["upper", "lower"]], allowed: [] }
    ],
    [
        "a.example.test",
        "minlength: 8; maxlength: 40; required: upper; required: [!#$%&*@^]; allowed: lower,digit;",
        {
            minLength: 8,
            maxLength: 40,
            required: [["upper"], [{ custom: "!#$%&*@^" }]],
            allowed: ["lower", "digit"]
        }
    ],
    [
        "b.example.test",
        "minlength: 8; maxlength: 20; max-consecutive: 2; required: lower, upper; required: digit;",
        {
            minLength: 8,
            maxLength: 20,
            maxConsecutive: 2,
            required: [["lower", "upper"], ["digit"]],
            allowed: []
        }
    ],
    [
        "c.example.test",
        "minlength: 8; maxlength: 8; max-consecutive: 3; required: digit; required: upper,lower,[#$+./:=?@[^_|~]];",
        {
            minLength: 8,
            maxLength: 8,
            maxConsecutive: 3,
            required: [["digit"], ["upper", "lower", { custom: "#$+./:=?@[^_|~]" }]],
            allowed: []
        }
    ],
    [
        "d.example.test",
        "minlength: 8; maxlength: 20; max-consecutive: 2; required: upper; required: digit; allowed: lower, [-_&#@];",
        {
            minLength: 8,
            maxLength: 20,
            maxConsecutive: 2,
            required: [["upper"], ["digit"]],
            allowed: ["lower", { custom: "-_&#@" }]
        }
    ],
    [
        "e.example.test",
        "minlength: 8; required: digit; required: [- !\"#$&'()*+,.:;<=>?@[^_`{|}~]]; allowed: lower, upper;",
        {
            minLength: 8,
            required: [["digit"], [{ custom: "- !\"#$&'()*+,.:;<=>?@[^_`{|}~]" }]],
            allowed: ["lower", "upper"]
        }
    ],
    [
        "f.example.test",
        "minlength: 8; maxlength: 14; required: lower; required: upper; required: digit; required: [@$!%*?&];",
        {
            minLength: 8,
            maxLength: 14,
            required: [["lower"], ["upper"], ["digit"], [{ custom: "@$!%*?&" }]],
            allowed: []
        }
    ],
    [
        "g.example.test",
        "minlength: 8; maxlength: 63; required: lower; required: upper; required: digit; allowed: ascii-printable;",
        {
            minLength: 8,
            maxLength: 63,
            required: [["lower"], ["upper"], ["digit"]],
            allowed: ["ascii-printable"]
        }
    ],
    [
        "h.example.test",
        "minlength: 8; maxlength: 20; required: lower, upper; required: digit; allowed: unicode;",
        { minLength: 8, maxLength: 20, required: [["lower", "upper"], ["digit"]], allowed: ["unicode"] }
    ],
    [
        "i.example.test",
        "minlength: 9; allowed: lower; required: upper; required: digit; required: [~!@#$%^&*()_+{}|;,.<>?[]];",
        {
            minLength: 9,
            required: [["upper"], ["digit"], [{ custom: "~!@#$%^&*()_+{}|;,.<>?[]" }]],
            allowed: ["lower"]
        }
    ],
    [
        "j.example.test",
        "minlength: 8; required: lower, upper; required: digit,special;",
        { minLength: 8, required: [["lower", "upper"], ["digit", "special"]], allowed: [] }
    ],
    ["k.example.test", "minlength: 4; maxlength: 4;", { minLength: 4, maxLength: 4, required: [], allowed: [] }],
    [
        "l.example.test",
        "minlength: 6; maxlength: 6; allowed: digit; max-consecutive: 3;",
        { minLength: 6, maxLength: 6, maxConsecutive: 3, required: [], allowed: ["digit"] }
    ]
];

describe("parsePasswordRules: real rules from the Apple quirks data", () => {
    it.each(REAL_RULES)("%s: %s", (_domain, text, expected) => {
        expect(parsePasswordRules(text)).toEqual(expected);
    });

    it("drops non-ASCII characters from custom sets (Apple's parser ignores them too)", () => {
        expect(
            parsePasswordRules(
                "minlength: 8; required: lower; required: upper; required: digit, [-~!#$%&_+=|(){}[:;\"’<>,.? ]];"
            )
        ).toEqual({
            minLength: 8,
            required: [["lower"], ["upper"], ["digit", { custom: "-~!#$%&_+=|(){}[:;\"<>,.? ]" }]],
            allowed: []
        });
        expect(parsePasswordRules("minlength: 8; allowed: [-!\"§$%&/()=?;:_+*'#];")).toEqual({
            minLength: 8,
            required: [],
            allowed: [{ custom: "-!\"$%&/()=?;:_+*'#" }]
        });
    });

    it("keeps a backslash and a literal ']' at the end of a custom set", () => {
        const rules = parsePasswordRules(
            "minlength: 8; required: lower; allowed: [@$!%*#?&^'_+=;:,.~/\\|{}()[\\]];"
        );
        expect(rules?.allowed).toEqual([{ custom: "@$!%*#?&^'_+=;:,.~/\\|{}()[\\]" }]);
    });
});

describe("requirements: comma list versus separate properties", () => {
    // Real rows: 1800flowers.com uses a comma list in one property, and account.xiaomi.com uses
    // both forms in one rule. access.service.gov.uk uses only separate properties.
    it("a comma list on one property is one requirement", () => {
        const rules = parsePasswordRules("minlength: 8; required: upper, lower;");
        expect(rules?.required).toEqual([["upper", "lower"]]);
    });

    it("separate required properties are separate requirements", () => {
        const rules = parsePasswordRules("minlength: 8; required: upper; required: lower;");
        expect(rules?.required).toEqual([["upper"], ["lower"]]);
    });

    it("the two forms are different rules, with different char sets for generation", () => {
        const list = parsePasswordRules("minlength: 8; required: upper, lower;")!;
        const separate = parsePasswordRules("minlength: 8; required: upper; required: lower;")!;
        expect(list.required).not.toEqual(separate.required);
        expect(requirementCharSets(list)).toEqual([LETTERS.slice(0, 26) + LETTERS.slice(26)]);
        expect(requirementCharSets(separate)).toEqual([LETTERS.slice(0, 26), LETTERS.slice(26)]);
    });

    it("1800flowers.com: one letter requirement and one digit requirement", () => {
        const rules = parsePasswordRules("minlength: 6; required: lower, upper; required: digit;")!;
        expect(requirementCharSets(rules)).toEqual([LETTERS, DIGITS]);
        expect(allowedCharSet(rules)).toBe(DIGITS + LETTERS);
    });

    it("access.service.gov.uk: each separate property adds one requirement", () => {
        const rules = parsePasswordRules(
            "minlength: 10; required: lower; required: upper; required: digit; required: special;"
        )!;
        expect(requirementCharSets(rules)).toEqual([
            "abcdefghijklmnopqrstuvwxyz",
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
            DIGITS,
            expandCharClass("special")
        ]);
        // Required classes are allowed too, so the allowed set is all printable characters here.
        expect(allowedCharSet(rules)).toBe(expandCharClass("ascii-printable"));
    });

    it("an empty required property adds no requirement", () => {
        expect(parsePasswordRules("minlength: 8; required: ;")?.required).toEqual([]);
    });
});

describe("requirementCharSets and allowedCharSet", () => {
    it("requirement sets are the union of each requirement's classes, in code point order", () => {
        const rules = parsePasswordRules("minlength: 8; required: [#!], digit, lower;")!;
        expect(requirementCharSets(rules)).toEqual(["!#0123456789abcdefghijklmnopqrstuvwxyz"]);
    });

    it("the allowed set adds the required classes to the allowed classes", () => {
        const rules = parsePasswordRules("minlength: 8; required: digit; allowed: [-_&#@];")!;
        expect(allowedCharSet(rules)).toBe("#&-0123456789@_");
    });

    it("with no allowed property the required classes are the allowed set", () => {
        const rules = parsePasswordRules("minlength: 8; required: digit; required: upper;")!;
        expect(allowedCharSet(rules)).toBe(DIGITS + "ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    });

    it("with no allowed and no required classes the allowed set is ascii-printable", () => {
        const rules = parsePasswordRules("minlength: 8; maxlength: 12;")!;
        expect(allowedCharSet(rules)).toBe(expandCharClass("ascii-printable"));
    });

    it("unicode is not expanded: the explicit set omits it, and containsUnicode reports it", () => {
        const rules = parsePasswordRules(
            "minlength: 8; maxlength: 20; required: lower, upper; required: digit; allowed: unicode;"
        )!;
        expect(allowedCharSet(rules)).toBe(DIGITS + LETTERS);
        expect(containsUnicode(rules.allowed)).toBe(true);
    });

    it("a requirement made only of unicode has an empty explicit set", () => {
        const rules = parsePasswordRules("minlength: 8; required: unicode;")!;
        expect(requirementCharSets(rules)).toEqual([""]);
        expect(containsUnicode(rules.required[0])).toBe(true);
    });

    it("a custom set keeps its own characters in the allowed set", () => {
        const rules = parsePasswordRules(
            "minlength: 8; required: upper; required: digit; allowed: lower, [-_&#@];"
        )!;
        const allowed = allowedCharSet(rules);
        for (const ch of "-_&#@" + LETTERS.slice(26) + "ABCDEFGHIJKLMNOPQRSTUVWXYZ" + DIGITS) {
            expect(allowed).toContain(ch);
        }
        expect(allowed).toHaveLength(new Set(allowed).size);
    });
});

describe("parsePasswordRules: tolerance", () => {
    it("ignores case and whitespace variations", () => {
        expect(parsePasswordRules("  MinLength :  8 ;REQUIRED:Upper,  LOWER ;")).toEqual({
            minLength: 8,
            required: [["upper", "lower"]],
            allowed: []
        });
    });

    it("ignores unknown property names and unknown class names", () => {
        expect(parsePasswordRules("future-thing: 3; minlength: 8; required: emoji, digit;")).toEqual({
            minLength: 8,
            required: [["digit"]],
            allowed: []
        });
    });

    it("keeps a hyphen only at the start or end of a custom set", () => {
        expect(parsePasswordRules("required: [a-b];")?.required).toEqual([[{ custom: "ab" }]]);
        expect(parsePasswordRules("required: [ab-];")?.required).toEqual([[{ custom: "ab-" }]]);
        expect(parsePasswordRules("required: [-ab];")?.required).toEqual([[{ custom: "-ab" }]]);
    });

    it("keeps a space inside a custom set and ignores trailing empty list items", () => {
        expect(parsePasswordRules("allowed: [ !#], lower,;")).toEqual({
            required: [],
            allowed: [{ custom: " !#" }, "lower"]
        });
    });

    it("accepts a rules string without a trailing semicolon", () => {
        expect(parsePasswordRules("minlength: 8; maxlength: 20")).toEqual({
            minLength: 8,
            maxLength: 20,
            required: [],
            allowed: []
        });
    });
});

describe("parsePasswordRules: rejects unusable input", () => {
    it.each([
        ["empty string", ""],
        ["whitespace only", "   ;  ; "],
        ["no recognised property", "foo: bar; baz: 3;"],
        ["minlength greater than maxlength", "minlength: 10; maxlength: 8;"],
        ["negative minlength", "minlength: -1;"],
        ["non-integer maxlength", "maxlength: 1.5;"],
        ["non-numeric minlength", "minlength: abc;"],
        ["property without a colon", "minlength 8;"],
        ["property with an empty name", ": 8;"],
        ["unclosed custom set", "required: [abc;"],
        ["empty custom set", "required: [];"],
        ["custom set holding only non-ASCII characters", "required: [ä];"],
        ["junk after a custom set", "required: [abc]x;"]
    ])("%s", (_label, text) => {
        expect(parsePasswordRules(text)).toBeNull();
    });

    it("rejects a non-string", () => {
        expect(parsePasswordRules(undefined as unknown as string)).toBeNull();
    });
});

describe("expandCharClass", () => {
    it("expands the letter and digit classes", () => {
        expect(expandCharClass("upper")).toBe("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
        expect(expandCharClass("lower")).toBe("abcdefghijklmnopqrstuvwxyz");
        expect(expandCharClass("digit")).toBe("0123456789");
    });

    it("expands special to Apple's set: every ASCII-printable non-alphanumeric character", () => {
        const special = expandCharClass("special");
        expect(special).toHaveLength(33);
        expect(special).toBe(" !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");
        expect(special).not.toMatch(/[A-Za-z0-9]/);
    });

    it("expands ascii-printable to U+0020 to U+007E", () => {
        const printable = expandCharClass("ascii-printable");
        expect(printable).toHaveLength(95);
        expect(printable[0]).toBe(" ");
        expect(printable[94]).toBe("~");
    });

    it("returns the empty string for unicode, which callers must treat as 'any character'", () => {
        expect(expandCharClass("unicode")).toBe("");
    });

    it("returns the literal characters of a custom set", () => {
        expect(expandCharClass({ custom: "-_&#@" })).toBe("-_&#@");
    });
});
