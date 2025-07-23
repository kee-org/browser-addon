import PublicSuffixList from "@gorhill/publicsuffixlist";
import punycode from "punycode/";
import { beforeAll, describe, expect, it } from "vitest";
import { validateRpId } from "../../passkeys/rpId";
import { pslData } from "../../common/PublicSuffixListData";

// The same list and converter the extension uses (src/common/utils.ts).
let psl: typeof PublicSuffixList;
beforeAll(() => {
    // The package default export is a shared instance, as in src/common/utils.ts.
    psl = PublicSuffixList;
    psl.parse(pslData, punycode.toASCII);
});

const run = (origin: string, requested: string | null) => validateRpId(new URL(origin), requested, psl);
const ok = (rpId: string) => ({ rpId });
const fall = (reason: string) => ({ fallthrough: reason });

describe("validateRpId table (16.1)", () => {
    const rows: [string, string | null, unknown, string][] = [
        ["https://login.example.com", "example.com", ok("example.com"), "parent domain"],
        ["https://login.example.com", "login.example.com", ok("login.example.com"), "exact host"],
        ["https://login.example.com", null, ok("login.example.com"), "host as default"],
        ["https://shop.example.co.uk", "example.co.uk", ok("example.co.uk"), "registrable under a 2-level suffix"],
        ["https://example.co.uk", "co.uk", fall("public-suffix"), "2-level public suffix as RP ID"],
        ["https://foo.github.io", "github.io", fall("public-suffix"), "private suffix as RP ID"],
        ["https://evilexample.com", "example.com", fall("not-a-suffix"), "not a whole-label suffix"],
        ["https://example.com", "com", fall("single-label"), "single-label public suffix"],
        ["https://example.com", "EXAMPLE.com", fall("syntax"), "uppercase RP ID"],
        ["https://example.com", "example.com:8443", fall("syntax"), "RP ID with a port"],
        ["https://example.com", "example.com.", fall("syntax"), "trailing dot"],
        ["https://example.com", "münchen.de", fall("syntax"), "non-ASCII RP ID"],
        ["https://localhost:8443", null, ok("localhost"), "localhost over https"],
        ["http://localhost:3000", null, ok("localhost"), "localhost over http"],
        ["http://app.localhost:3000", "localhost", ok("localhost"), "localhost parent of .localhost"],
        ["http://127.0.0.1", null, fall("ip-host"), "IPv4 literal"],
        ["https://[::1]", null, fall("ip-host"), "IPv6 literal"],
        ["http://example.com", null, fall("insecure"), "http non-local"],
        ["data:text/html,hello", null, fall("insecure"), "data: URL"],
        ["about:blank", null, fall("insecure"), "about: URL"],
        ["blob:https://example.com/abc", null, fall("insecure"), "blob: URL"],
        ["file:///tmp/x.html", null, fall("insecure"), "file: URL"],
        ["https://user:pass@example.com", null, fall("userinfo"), "userinfo with password"],
        ["https://user@example.com", "example.com", fall("userinfo"), "userinfo with user only"],
        ["https://intranet", null, fall("single-label"), "single-label host"],
        ["https://example.com", "", fall("length"), "empty RP ID"],
        ["https://example.com", "x".repeat(254), fall("length"), "254-character RP ID"]
    ];

    for (const [origin, requested, expected, name] of rows) {
        it(`${name}: ${origin} / ${requested ?? "null"}`, () => {
            expect(run(origin, requested)).toEqual(expected);
        });
    }
});

describe("validateRpId host and label handling", () => {
    it("accepts a 253-character RP ID made of valid labels", () => {
        const label = "a".repeat(63);
        const rpId = [label, label, label, "a".repeat(61)].join(".");
        expect(rpId.length).toBe(253);
        expect(run(`https://x.${rpId}`, rpId)).toEqual(ok(rpId));
    });

    it("rejects a label of 64 characters", () => {
        const rpId = "a".repeat(64) + ".example.com";
        expect(run(`https://x.${rpId}`, rpId)).toEqual(fall("syntax"));
    });

    it("rejects underscores, leading hyphens and empty labels", () => {
        expect(run("https://a.example.com", "a_b.example.com")).toEqual(fall("syntax"));
        expect(run("https://a.example.com", "-a.example.com")).toEqual(fall("syntax"));
        expect(run("https://a.example.com", "a..example.com")).toEqual(fall("syntax"));
        expect(run("https://a.example.com", ".example.com")).toEqual(fall("syntax"));
    });

    it("treats the punycode form of an IDN host as an ordinary ASCII host", () => {
        expect(run("https://xn--mnchen-3ya.de", null)).toEqual(ok("xn--mnchen-3ya.de"));
    });

    it("uses the punycode form when the RP ID is the punycode form of a suffix", () => {
        expect(run("https://a.xn--mnchen-3ya.de", "xn--mnchen-3ya.de")).toEqual(ok("xn--mnchen-3ya.de"));
    });

    it("refuses a non-ASCII RP ID even when the host is its punycode form", () => {
        expect(run("https://xn--mnchen-3ya.de", "münchen.de")).toEqual(fall("syntax"));
    });

    it("does not let a trailing dot on the host widen the match", () => {
        // WHATWG keeps the trailing dot in the host, so the suffix test fails and the browser handles it.
        expect(run("https://example.com.", "example.com")).toEqual(fall("not-a-suffix"));
        expect(run("https://login.example.com.", "example.com.")).toEqual(fall("syntax"));
    });

    it("ignores the port of the origin for the RP ID", () => {
        expect(run("https://login.example.com:8443", "example.com")).toEqual(ok("example.com"));
    });

    it("is case-insensitive for the host (WHATWG lowercases it) but never accepts an uppercase RP ID", () => {
        expect(run("https://LOGIN.Example.COM", null)).toEqual(ok("login.example.com"));
        expect(run("https://login.example.com", "Example.com")).toEqual(fall("syntax"));
    });

    it("rejects a hostname that is a prefix of a longer label", () => {
        expect(run("https://example.com.evil.net", "example.com")).toEqual(fall("not-a-suffix"));
    });
});

describe("validateRpId hostile inputs", () => {
    it("is total for non-string RP IDs and unusual values", () => {
        const url = new URL("https://login.example.com");
        for (const requested of [42, {}, ["example.com"], Symbol("x")]) {
            expect(() => validateRpId(url, requested as never, psl)).not.toThrow();
            expect(validateRpId(url, requested as never, psl)).toHaveProperty("fallthrough");
        }
    });

    it("is total when the origin is not a URL", () => {
        const values: unknown[] = [null, undefined, "https://example.com", { protocol: 1 }, {}];
        for (const origin of values) {
            expect(() => validateRpId(origin as never, null, psl)).not.toThrow();
            expect(validateRpId(origin as never, null, psl)).toEqual(fall("bad-input"));
        }
    });

    it("is total when the public suffix list throws", () => {
        const broken = {
            getPublicSuffix: () => {
                throw new Error("boom");
            },
            getDomain: () => {
                throw new Error("boom");
            }
        };
        expect(validateRpId(new URL("https://login.example.com"), "example.com", broken)).toEqual(fall("bad-input"));
    });

    it("treats a Proxy-wrapped requested value as unparsable", () => {
        const proxy = new Proxy({}, { get: () => "example.com" });
        expect(validateRpId(new URL("https://login.example.com"), proxy as never, psl)).toEqual(fall("syntax"));
    });

    it("refuses RP IDs with lone surrogates or non-BMP characters as syntax errors", () => {
        expect(run("https://example.com", "exa\uD800mple.com")).toEqual(fall("syntax"));
        expect(run("https://example.com", "example.com\u{1F600}")).toEqual(fall("syntax"));
        expect(run("https://example.com", "\uDC00")).toEqual(fall("syntax"));
    });

    it("does not treat prototype names as special", () => {
        expect(run("https://__proto__.example.com", null)).toEqual(fall("syntax"));
        expect(run("https://example.com", "constructor")).toEqual(fall("not-a-suffix"));
    });

    it("never returns an RP ID that is not a suffix of the host (exhaustive over small inputs)", () => {
        const hosts = ["a.example.com", "example.com", "x.y.example.co.uk", "localhost", "app.localhost"];
        const candidates = ["example.com", "com", "co.uk", "example.co.uk", "y.example.co.uk", "localhost", "a", "x.example.com", "a.example.com"];
        for (const host of hosts) {
            for (const candidate of candidates) {
                const result = run(`https://${host}`, candidate);
                if ("rpId" in result) {
                    expect(host === result.rpId || host.endsWith("." + result.rpId)).toBe(true);
                }
            }
        }
    });
});
