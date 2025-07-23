import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import {
    buildAppleQuirks,
    changePasswordUrlProblem,
    domainKeyProblem,
    serializeAppleQuirks,
    SiteDataShapeError
} from "../common/siteData/validate";
import { parsePasswordRules } from "../common/passwordRules";
import {
    changePasswordUrlFor,
    hostnameCandidates,
    lookupForHostname,
    passwordRulesFor
} from "../common/siteData";

const COMMIT = "2f72ab38f8b252ad0b7698e4440efb9a2710aa9d";

describe("domainKeyProblem", () => {
    it.each([
        ["example.com", null],
        ["a.b.example.co.uk", null],
        ["xn--bcher-kva.example", null],
        ["Example.com", "not a lowercase hostname"],
        ["https://example.com", "not a lowercase hostname"],
        ["example.com/path", "not a lowercase hostname"],
        ["example.com:8443", "not a lowercase hostname"],
        ["", "not a lowercase hostname"],
        ["1.2.3.4", "IP address"],
        ["com", "public suffix (or unknown TLD)"],
        ["co.uk", "public suffix (or unknown TLD)"],
        ["gov.br", "public suffix (or unknown TLD)"],
        ["myshopify.com", "public suffix (or unknown TLD)"]
    ])("%s -> %s", (key, expected) => {
        expect(domainKeyProblem(key)).toBe(expected);
    });
});

describe("changePasswordUrlProblem", () => {
    it.each([
        ["example.com", "https://example.com/account/password", null],
        ["example.com", "https://login.example.com/", null],
        ["example.com", "http://example.com/", "not https"],
        ["example.com", "not a url", "unparseable URL"],
        ["example.com", "https://evil.net/example.com", "URL host is not the domain or a subdomain of it"],
        ["example.com", "https://notexample.com/", "URL host is not the domain or a subdomain of it"],
        ["example.com", "https://user:pw@example.com/", "URL contains credentials"]
    ])("%s %s", (domain, url, expected) => {
        expect(changePasswordUrlProblem(domain, url)).toBe(expected);
    });
});

describe("buildAppleQuirks", () => {
    const raw = {
        passwordRules: {
            "zeta.example": { "password-rules": "minlength: 8; required: digit;" },
            "alpha.example": { "password-rules": "minlength: 6; maxlength: 12;" },
            "bad-rules.example": { "password-rules": "minlength: 10; maxlength: 8;" },
            "exact.example": {
                "password-rules": "minlength: 8;",
                "exact-domain-match-only": true
            },
            "Upper.example": { "password-rules": "minlength: 8;" },
            "gov.br": { "password-rules": "minlength: 8;" }
        },
        changePasswordUrls: {
            "zeta.example": "https://zeta.example/change",
            "alpha.example": "https://www.alpha.example/settings",
            "off-site.example": "https://elsewhere.test/",
            "plain.example": "http://plain.example/"
        }
    };

    it("keeps usable entries, sorts keys and reports each drop with a reason", () => {
        const { data, report } = buildAppleQuirks(raw, COMMIT);
        expect(Object.keys(data.passwordRules)).toEqual(["alpha.example", "zeta.example"]);
        expect(Object.keys(data.changePasswordUrls)).toEqual(["alpha.example", "zeta.example"]);
        expect(data.passwordRules["zeta.example"]).toBe("minlength: 8; required: digit;");
        expect(data.source).toBe("https://github.com/apple/password-manager-resources");
        expect(data.commit).toBe(COMMIT);
        expect(data.license).toBe("MIT, Copyright (c) Apple Inc. (see NOTICE.md)");

        expect(report.passwordRules.kept).toBe(2);
        expect(report.passwordRules.dropped).toEqual([
            { domain: "Upper.example", reason: "not a lowercase hostname" },
            { domain: "bad-rules.example", reason: "rules string does not parse" },
            { domain: "exact.example", reason: "exact-domain-match-only is not supported" },
            { domain: "gov.br", reason: "public suffix (or unknown TLD)" }
        ]);
        expect(report.changePasswordUrls.kept).toBe(2);
        expect(report.changePasswordUrls.dropped.map(d => d.domain)).toEqual([
            "off-site.example",
            "plain.example"
        ]);
    });

    it("produces the same output whatever the input key order", () => {
        const reversed = {
            passwordRules: Object.fromEntries(Object.entries(raw.passwordRules).reverse()),
            changePasswordUrls: Object.fromEntries(Object.entries(raw.changePasswordUrls).reverse())
        };
        expect(serializeAppleQuirks(buildAppleQuirks(reversed, COMMIT).data)).toBe(
            serializeAppleQuirks(buildAppleQuirks(raw, COMMIT).data)
        );
    });

    it("throws on a malformed shape, which is fatal rather than a drop", () => {
        const cases: Array<[string, unknown]> = [
            ["top level is an array", { passwordRules: [], changePasswordUrls: raw.changePasswordUrls }],
            [
                "rule entry is not an object",
                { passwordRules: { "a.example": "minlength: 8;" }, changePasswordUrls: raw.changePasswordUrls }
            ],
            [
                "rule entry has no password-rules string",
                {
                    passwordRules: { "a.example": { "password-rules": 8 } },
                    changePasswordUrls: raw.changePasswordUrls
                }
            ],
            [
                "change-password entry is not a string",
                { passwordRules: raw.passwordRules, changePasswordUrls: { "a.example": ["x"] } }
            ]
        ];
        for (const [, input] of cases) {
            expect(() => buildAppleQuirks(input as never, COMMIT)).toThrow(SiteDataShapeError);
        }
    });

    it("throws when a dataset ends up with no usable entries", () => {
        expect(() =>
            buildAppleQuirks({ passwordRules: {}, changePasswordUrls: raw.changePasswordUrls }, COMMIT)
        ).toThrow(SiteDataShapeError);
    });

    it("rejects a commit that is not a 40-character SHA", () => {
        expect(() => buildAppleQuirks(raw, "main")).toThrow(SiteDataShapeError);
        expect(() => buildAppleQuirks(raw, COMMIT.toUpperCase())).toThrow(SiteDataShapeError);
    });
});

describe("serializeAppleQuirks", () => {
    it("writes compact JSON with a trailing newline", () => {
        const { data } = buildAppleQuirks(
            {
                passwordRules: { "a.example": { "password-rules": "minlength: 8;" } },
                changePasswordUrls: { "a.example": "https://a.example/" }
            },
            COMMIT
        );
        const text = serializeAppleQuirks(data);
        expect(text.endsWith("}\n")).toBe(true);
        expect(text.slice(0, -1)).not.toMatch(/\n|\s{2}/);
        expect(JSON.parse(text)).toEqual(data);
    });
});

describe("committed appleQuirks.json", () => {
    const committed = JSON.parse(
        readFileSync(resolve(__dirname, "../common/siteData/appleQuirks.json"), "utf8")
    );

    it("has the expected header and pinned commit", () => {
        expect(committed.commit).toMatch(/^[0-9a-f]{40}$/);
        expect(committed.source).toBe("https://github.com/apple/password-manager-resources");
        expect(committed.license).toBe("MIT, Copyright (c) Apple Inc. (see NOTICE.md)");
    });

    it("contains only entries that pass validation", () => {
        for (const [domain, rules] of Object.entries<string>(committed.passwordRules)) {
            expect(domainKeyProblem(domain)).toBeNull();
            expect(parsePasswordRules(rules)).not.toBeNull();
        }
        for (const [domain, url] of Object.entries<string>(committed.changePasswordUrls)) {
            expect(domainKeyProblem(domain)).toBeNull();
            expect(changePasswordUrlProblem(domain, url)).toBeNull();
        }
    });
});

describe("hostnameCandidates", () => {
    it("lists the host and parents, stopping at the registrable domain", () => {
        expect(hostnameCandidates("a.b.example.com")).toEqual([
            "a.b.example.com",
            "b.example.com",
            "example.com"
        ]);
        expect(hostnameCandidates("Example.CO.UK.")).toEqual(["example.co.uk"]);
    });

    it("returns nothing for public suffixes, IP addresses and empty input", () => {
        expect(hostnameCandidates("co.uk")).toEqual([]);
        expect(hostnameCandidates("192.168.0.1")).toEqual([]);
        expect(hostnameCandidates("")).toEqual([]);
    });
});

describe("lookupForHostname", () => {
    const map = { "example.com": "parent", "sub.example.com": "child" };

    it("prefers the most specific entry", () => {
        expect(lookupForHostname(map, "sub.example.com")).toBe("child");
        expect(lookupForHostname(map, "x.sub.example.com")).toBe("child");
        expect(lookupForHostname(map, "other.example.com")).toBe("parent");
        expect(lookupForHostname(map, "example.com")).toBe("parent");
    });

    it("does not match a sibling or an unrelated domain", () => {
        expect(lookupForHostname(map, "example.org")).toBeNull();
        expect(lookupForHostname(map, "notexample.com")).toBeNull();
    });

    it("ignores inherited object properties", () => {
        expect(lookupForHostname({}, "constructor.example")).toBeNull();
    });
});

describe("bundled lookups", () => {
    it("finds a rule for the exact host and for a subdomain", () => {
        expect(passwordRulesFor("163.com")).toBe("minlength: 6; maxlength: 16;");
        expect(passwordRulesFor("MAIL.163.com")).toBe("minlength: 6; maxlength: 16;");
    });

    it("finds a change-password URL through a parent domain", () => {
        expect(changePasswordUrlFor("www.11st.co.kr")).toBe(
            "https://www.11st.co.kr/register/popupModifyPWD.tmall"
        );
    });

    it("returns null for unknown hosts, public suffixes and IP addresses", () => {
        expect(passwordRulesFor("unknown-site.example")).toBeNull();
        expect(changePasswordUrlFor("unknown-site.example")).toBeNull();
        expect(passwordRulesFor("co.uk")).toBeNull();
        expect(passwordRulesFor("127.0.0.1")).toBeNull();
    });
});
