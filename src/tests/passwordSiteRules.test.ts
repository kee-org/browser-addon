import { describe, expect, it } from "vitest";
import { hostnameOf, siteRulesFor, siteRulesProfile } from "../background/passwordSiteRules";
import { MAX_PASSWORD_RULES_LENGTH, passwordRulesAttribute } from "../common/passwordRules";

// A host that is in the bundled Apple data (see src/common/siteData/appleQuirks.json).
const DATASET_HOST = "1800flowers.com";
const DATASET_RULES = "minlength: 6; required: lower, upper; required: digit;";

describe("hostnameOf", () => {
    it("returns the lower-case host of an http or https URL", () => {
        expect(hostnameOf("https://User:pw@Example.COM:8443/login?x=1")).toBe("example.com");
        expect(hostnameOf("http://example.org/")).toBe("example.org");
    });

    it("returns null for other schemes and for junk", () => {
        expect(hostnameOf("about:blank")).toBeNull();
        expect(hostnameOf("file:///etc/passwd")).toBeNull();
        expect(hostnameOf("chrome://settings")).toBeNull();
        expect(hostnameOf("not a url")).toBeNull();
        expect(hostnameOf(undefined as unknown as string)).toBeNull();
    });
});

describe("siteRulesFor from the dataset", () => {
    it("uses the rules for the host", () => {
        expect(siteRulesFor(`https://${DATASET_HOST}/signup`)).toEqual({
            source: "site-data",
            rulesText: DATASET_RULES,
            host: DATASET_HOST
        });
    });

    it("walks up to the parent domain for a subdomain", () => {
        expect(siteRulesFor(`https://accounts.${DATASET_HOST}/`)?.source).toBe("site-data");
    });

    it("returns null for a host with no rules", () => {
        expect(siteRulesFor("https://no-rules-here.example/")).toBeNull();
    });

    it("returns null for an IP address with no page rules", () => {
        expect(siteRulesFor("http://127.0.0.1:8080/")).toBeNull();
    });
});

describe("siteRulesFor with page-supplied rules", () => {
    it("prefers the page's rules over the dataset", () => {
        expect(siteRulesFor(`https://${DATASET_HOST}/`, "minlength: 9; required: digit;")).toEqual({
            source: "page-attribute",
            rulesText: "minlength: 9; required: digit;",
            host: DATASET_HOST
        });
    });

    it("uses page rules for a host with no dataset entry", () => {
        expect(siteRulesFor("http://127.0.0.1:8080/password-rules.html", "minlength: 12;")?.source).toBe(
            "page-attribute"
        );
    });

    it("returns null when the page's rules do not parse, without falling back to the dataset", () => {
        expect(siteRulesFor(`https://${DATASET_HOST}/`, "minlength: 9; maxlength: 8;")).toBeNull();
        expect(siteRulesFor(`https://${DATASET_HOST}/`, "!!!")).toBeNull();
        expect(siteRulesFor(`https://${DATASET_HOST}/`, "minlength: 99999999999999999999999999999")).not.toBeNull();
    });

    it("refuses an over-long page value instead of truncating it", () => {
        const long = "required: digit; ".repeat(40);
        expect(long.length).toBeGreaterThan(MAX_PASSWORD_RULES_LENGTH);
        expect(siteRulesFor(`https://${DATASET_HOST}/`, long)).toBeNull();
    });

    it("ignores an empty page value and uses the dataset", () => {
        expect(siteRulesFor(`https://${DATASET_HOST}/`, "   ")?.source).toBe("site-data");
    });

    it("never returns a result for a non-web URL, even with page rules", () => {
        expect(siteRulesFor("about:blank", "minlength: 12;")).toBeNull();
    });

    it("does not throw for unicode or nested brackets in the page value", () => {
        expect(() => siteRulesFor("http://127.0.0.1/", "required: ü; allowed: [[]]] ; minlength: 8;")).not.toThrow();
        expect(() => siteRulesFor("http://127.0.0.1/", "required: [é]; minlength: 8;")).not.toThrow();
        expect(siteRulesFor("http://127.0.0.1/", "required: [é]; minlength: 8;")).toBeNull();
    });
});

describe("siteRulesProfile", () => {
    it("builds the profile and summary for the page's rules", () => {
        const result = siteRulesProfile(
            "http://127.0.0.1:8080/password-rules.html",
            "required: upper; required: lower; required: digit; allowed: [-_]; minlength: 12; maxlength: 16; max-consecutive: 2;"
        );
        expect(result.host).toBe("127.0.0.1");
        expect(result.profile.length).toBe(16);
        expect(result.profile.maxConsecutiveRepeats).toBe(2);
        expect(result.profile.requiredCharSets).toHaveLength(3);
        expect(result.summary.required).toEqual(["upper", "lower", "digit"]);
        expect(result.summary.symbols).toBe("-_");
    });

    it("returns null when there are no rules", () => {
        expect(siteRulesProfile("https://no-rules-here.example/")).toBeNull();
    });
});

describe("passwordRulesAttribute", () => {
    it("accepts a normal string as it is", () => {
        expect(passwordRulesAttribute("minlength: 8;")).toBe("minlength: 8;");
    });

    it("refuses non-strings, empty and blank values", () => {
        expect(passwordRulesAttribute(null)).toBeUndefined();
        expect(passwordRulesAttribute(undefined)).toBeUndefined();
        expect(passwordRulesAttribute(12)).toBeUndefined();
        expect(passwordRulesAttribute({ toString: () => "minlength: 8;" })).toBeUndefined();
        expect(passwordRulesAttribute("")).toBeUndefined();
        expect(passwordRulesAttribute("  \n ")).toBeUndefined();
    });

    it("accepts exactly 500 characters and refuses 501", () => {
        expect(passwordRulesAttribute("a".repeat(500))).toBe("a".repeat(500));
        expect(passwordRulesAttribute("a".repeat(501))).toBeUndefined();
    });

    it("keeps unicode text (it is parsed, never evaluated)", () => {
        expect(passwordRulesAttribute("required: ü; <script>x</script>")).toBe("required: ü; <script>x</script>");
    });
});
