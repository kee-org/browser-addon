import { describe, it, expect } from "vitest";
import { httpsEntryOnHttpPage } from "../common/insecurePage";

describe("httpsEntryOnHttpPage", () => {
    const cases: [string, string, (string | null | undefined)[] | null | undefined, boolean][] = [
        ["https page, https-only entry", "https://example.com/login", ["https://example.com/"], false],
        ["http page, https-only entry", "http://example.com/login", ["https://example.com/"], true],
        ["http page, http-only entry", "http://example.com/login", ["http://example.com/"], false],
        [
            "http page, entry with both http and https",
            "http://example.com/login",
            ["https://example.com/", "http://example.com/"],
            false
        ],
        [
            "http page, several https URLs",
            "http://example.com/login",
            ["https://example.com/", "https://login.example.com/"],
            true
        ],
        ["http page, entry with no URLs", "http://example.com/login", [], false],
        ["http page, undefined entry URLs", "http://example.com/login", undefined, false],
        ["http page, null entry URLs", "http://example.com/login", null, false],
        ["http page, blank URL only", "http://example.com/login", ["   "], false],
        ["http page, URL with whitespace", "http://example.com/login", ["  https://example.com/  "], true],
        ["http page, uppercase scheme in entry", "http://example.com/login", ["HTTPS://example.com/"], true],
        ["http page, uppercase scheme on page", "HTTP://example.com/login", ["https://example.com/"], true],
        ["undefined page URL", undefined, ["https://example.com/"], false],
        ["empty page URL", "", ["https://example.com/"], false],
        ["https page, entry with http only", "https://example.com/", ["http://example.com/"], false],
        ["schemeless entry URL is not treated as https", "http://example.com/", ["example.com"], false],
        ["file page", "file:///tmp/x.html", ["https://example.com/"], false]
    ];

    it.each(cases)("%s", (_name, pageUrl, entryUrls, expected) => {
        expect(httpsEntryOnHttpPage(pageUrl, entryUrls)).toBe(expected);
    });
});
