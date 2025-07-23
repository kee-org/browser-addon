import { describe, expect, it } from "vitest";
import { sameSite, siteLabel } from "../common/sameSite";

describe("sameSite", () => {
    const cases: [string | null | undefined, string | null | undefined, boolean, string][] = [
        // subdomains of the same registrable domain
        ["https://login.example.com/a", "https://app.example.com/b", true, "different subdomains"],
        ["https://example.com/", "https://www.example.com/", true, "bare domain vs www"],
        // different registrable domains
        ["https://login.example-idp.com/", "https://app.example.com/", false, "SSO IdP vs app"],
        ["https://example.com/", "https://example.co.uk/", false, "different TLDs"],
        ["https://example.co.uk/", "https://other.co.uk/", false, "public suffix is not a site"],
        ["https://example.com/", "https://example.org/", false, "unrelated domains"],
        // IPv4
        ["http://192.168.1.10/", "http://192.168.1.10:8080/", true, "same IPv4, port ignored"],
        ["http://192.168.1.10/", "http://192.168.1.11/", false, "different IPv4"],
        // localhost (no registrable domain: exact host is used)
        ["http://localhost:3000/", "http://localhost:8080/", true, "localhost ports ignored"],
        ["http://localhost/", "http://127.0.0.1/", false, "localhost vs loopback IP"],
        // ports and schemes
        ["https://example.com:8443/", "https://example.com/", true, "port ignored"],
        ["http://example.com/", "https://example.com/", true, "scheme ignored"],
        // punycode vs unicode forms of the same host
        ["https://xn--bcher-kva.example/", "https://bücher.example/", true, "punycode equals unicode"],
        ["https://xn--bcher-kva.example/", "https://example/", false, "punycode differs"],
        // malformed / missing input
        [undefined, "https://example.com/", false, "undefined first"],
        ["https://example.com/", undefined, false, "undefined second"],
        [null, null, false, "both null"],
        ["", "", false, "empty strings"],
        ["https://", "https://example.com/", false, "scheme only"],
        ["not a url at all", "https://example.com/", false, "garbage input"],
        ["about:blank", "https://example.com/", false, "about: URL"],
        ["chrome://extensions/", "https://example.com/", false, "browser-internal URL"],
        ["file:///home/user/x.html", "https://example.com/", false, "file URL has no host"],
        ["chrome://extensions/", "chrome://settings/", false, "two internal pages are not one site"]
    ];
    it.each(cases)("%s vs %s -> %s (%s)", (a, b, expected) => {
        expect(sameSite(a as string, b as string)).toBe(expected);
    });

    it("is symmetric", () => {
        expect(sameSite("https://a.example.com/", "https://b.example.com/")).toBe(
            sameSite("https://b.example.com/", "https://a.example.com/")
        );
    });
});

describe("siteLabel", () => {
    it("returns the full host including subdomain", () => {
        expect(siteLabel("https://login.example-idp.com/path?q=1")).toBe("login.example-idp.com");
    });
    it("includes a non-default port", () => {
        expect(siteLabel("http://localhost:3000/")).toBe("localhost:3000");
    });
    it("returns null for missing or malformed input", () => {
        expect(siteLabel(undefined)).toBeNull();
        expect(siteLabel("")).toBeNull();
        expect(siteLabel("chrome://extensions/")).toBeNull();
    });
});
