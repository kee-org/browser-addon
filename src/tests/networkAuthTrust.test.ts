import { describe, expect, it } from "vitest";
import { canAutoSubmitNetworkAuth, NetworkAuthTrustDetails } from "../background/networkAuthTrust";

const d = (over: Partial<NetworkAuthTrustDetails>): NetworkAuthTrustDetails => ({
    url: "https://intranet.example.com/private/",
    frameId: 0,
    type: "main_frame",
    isProxy: false,
    ...over
});

describe("canAutoSubmitNetworkAuth", () => {
    const cases: [string, NetworkAuthTrustDetails, boolean][] = [
        ["main-frame, no initiator (typed/bookmarked URL)", d({}), true],
        ["main-frame, same-origin initiator", d({ initiator: "https://intranet.example.com" }), true],
        ["main-frame, same-site different subdomain initiator", d({ initiator: "https://www.example.com" }), true],
        ["main-frame, cross-site initiator (link click)", d({ initiator: "https://evil.test" }), false],
        ["sub_frame, same site", d({ frameId: 3, type: "sub_frame", initiator: "https://intranet.example.com" }), false],
        ["sub_frame, no initiator", d({ frameId: 3, type: "sub_frame" }), false],
        ["image in top frame, cross-site initiator (Chrome)", d({ frameId: 0, type: "image", url: "https://img.other.test/a.png", initiator: "https://evil.test" }), false],
        ["image in top frame, same-site initiator (Chrome)", d({ type: "image", url: "https://cdn.example.com/a.png", initiator: "https://www.example.com" }), true],
        ["image in top frame, no initiator", d({ type: "image", url: "https://cdn.example.com/a.png" }), false],
        ["script in top frame, cross-site originUrl (Firefox)", d({ type: "script", url: "https://lib.other.test/x.js", originUrl: "https://evil.test/page" }), false],
        ["script in top frame, same-site originUrl (Firefox)", d({ type: "script", url: "https://lib.example.com/x.js", originUrl: "https://www.example.com/page" }), true],
        ["script in top frame, cross-site documentUrl only (Firefox)", d({ type: "script", url: "https://lib.other.test/x.js", documentUrl: "https://evil.test/" }), false],
        ["script in top frame, no Firefox origin fields", d({ type: "script", url: "https://lib.other.test/x.js" }), false],
        ["Firefox originUrl wins over absent initiator on main frame (cross-site)", d({ originUrl: "https://evil.test/" }), false],
        ["Firefox originUrl same-site main frame", d({ originUrl: "https://intranet.example.com/home" }), true],
        ["opaque initiator 'null' on sub-resource", d({ type: "xmlhttprequest", initiator: "null" }), false],
        ["opaque initiator 'null' on main frame", d({ initiator: "null" }), false],
        ["non-http initiator scheme", d({ type: "script", initiator: "file:///tmp/x.html" }), false],
        ["proxy challenge in top frame, main navigation", d({ isProxy: true, url: "https://anything.example.org/" }), true],
        ["proxy challenge in top frame, cross-site initiator (exempt from initiator rule)", d({ isProxy: true, type: "image", url: "https://anything.example.org/a.png", initiator: "https://evil.test" }), true],
        ["proxy challenge in top frame, no initiator on sub-resource", d({ isProxy: true, type: "script", url: "https://a.example.org/x.js" }), true],
        ["proxy challenge in sub-frame", d({ isProxy: true, frameId: 2, type: "sub_frame" }), false],
        ["IPv4 host, same IP initiator", d({ url: "http://192.168.1.10/", type: "image", initiator: "http://192.168.1.10" }), true],
        ["IPv4 host, different IP initiator", d({ url: "http://192.168.1.10/", type: "image", initiator: "http://192.168.1.11" }), false],
        ["IPv4 host, same /24 different IP is a different site", d({ url: "http://192.168.1.10/", type: "image", initiator: "http://192.168.1.20" }), false],
        ["IPv4 host, hostname initiator is a different site", d({ url: "http://192.168.1.10/", type: "image", initiator: "http://router.example.com" }), false],
        ["localhost, same host initiator", d({ url: "http://localhost:8080/", type: "image", initiator: "http://localhost:8080" }), true],
        ["localhost, different host initiator", d({ url: "http://localhost:8080/", type: "image", initiator: "http://127.0.0.1:8080" }), false],
        ["malformed challenged URL", d({ url: "not a url" }), false],
        ["empty challenged URL", d({ url: "" }), false],
        ["non-http challenged URL", d({ url: "ftp://files.example.com/" }), false],
        ["malformed initiator", d({ type: "image", initiator: "::::" }), false],
        ["missing details", undefined as unknown as NetworkAuthTrustDetails, false],
        ["frameId missing", { url: "https://intranet.example.com/" } as unknown as NetworkAuthTrustDetails, false]
    ];

    it.each(cases)("%s", (_name, details, expected) => {
        expect(canAutoSubmitNetworkAuth(details)).toBe(expected);
    });

    it("never throws on malformed input", () => {
        const weird = [
            d({ url: "https://[::1" }),
            d({ initiator: "https://" }),
            d({ initiator: "javascript:alert(1)", type: "script" }),
            d({ originUrl: 42 as unknown as string, type: "script" }),
            d({ url: "https://intranet.example.com/", type: "image", initiator: "" })
        ];
        for (const w of weird) {
            expect(() => canAutoSubmitNetworkAuth(w)).not.toThrow();
            expect(canAutoSubmitNetworkAuth(w)).toBe(false);
        }
    });
});
