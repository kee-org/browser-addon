import { describe, expect, it } from "vitest";
import {
    buildContext,
    centredPosition,
    displayHost,
    displayUrl,
    isEmbedded,
    isPageRequest,
    mergeKeyOf,
    pageHostOf,
    proxyHostOf,
    type ChallengeDetails
} from "../background/networkAuthContext";
import { parseToDialog, type NetworkAuthEntryView } from "../common/networkAuthMessages";

const top: ChallengeDetails = { requestId: 1, url: "https://router.example/admin", realm: "Router", frameId: 0, type: "main_frame", tabId: 7 };

describe("displayHost", () => {
    it("shows the hostname in Unicode", () => {
        expect(displayHost("https://xn--bcher-kva.example/")).toBe("bücher.example");
    });

    it("includes an explicit port only", () => {
        expect(displayHost("https://router.example:8443/x")).toBe("router.example:8443");
        expect(displayHost("https://router.example:443/x")).toBe("router.example");
    });

    it("returns an empty string for an invalid URL", () => {
        expect(displayHost("not a url")).toBe("");
        expect(displayHost("")).toBe("");
    });
});

describe("displayUrl", () => {
    it("drops the query and fragment and shows the hostname in Unicode", () => {
        expect(displayUrl("https://xn--bcher-kva.example/a/b?token=secret#frag")).toBe("https://bücher.example/a/b");
    });

    it("keeps an explicit port", () => {
        expect(displayUrl("http://router.example:8080/")).toBe("http://router.example:8080/");
    });

    it("returns an empty string for an invalid URL", () => {
        expect(displayUrl("nope")).toBe("");
    });
});

describe("proxyHostOf", () => {
    it("adds the port only when it is a positive number", () => {
        expect(proxyHostOf({ ...top, isProxy: true, challenger: { host: "proxy.example", port: 3128 } })).toBe("proxy.example:3128");
        expect(proxyHostOf({ ...top, isProxy: true, challenger: { host: "proxy.example", port: 0 } })).toBe("proxy.example");
        expect(proxyHostOf({ ...top, isProxy: true, challenger: { host: "proxy.example" } })).toBe("proxy.example");
    });

    it("is null when this is not a proxy challenge or the challenger has no host", () => {
        expect(proxyHostOf({ ...top, isProxy: false, challenger: { host: "proxy.example", port: 3128 } })).toBeNull();
        expect(proxyHostOf({ ...top, isProxy: true })).toBeNull();
        expect(proxyHostOf({ ...top, isProxy: true, challenger: { port: 3128 } })).toBeNull();
    });
});

describe("isEmbedded", () => {
    it("is false only for the top frame's main document", () => {
        expect(isEmbedded({ ...top })).toBe(false);
        expect(isEmbedded({ ...top, type: "image" })).toBe(true);
        expect(isEmbedded({ ...top, frameId: 3 })).toBe(true);
        expect(isEmbedded({ ...top, type: undefined })).toBe(true);
    });
});

describe("isPageRequest", () => {
    it("is true for the top-level document, including a proxy challenge on a main_frame request", () => {
        expect(isPageRequest(top)).toBe(true);
        expect(isPageRequest({ ...top, isProxy: true, challenger: { host: "p", port: 3128 } })).toBe(true);
    });

    it("is true for a same-origin XHR or fetch made by the page in frame 0", () => {
        const xhr = { ...top, url: "https://router.example/api/data", type: "xmlhttprequest", initiator: "https://router.example" };
        expect(isPageRequest(xhr)).toBe(true);
        expect(isPageRequest({ ...xhr, initiator: undefined, documentUrl: "https://router.example/admin" })).toBe(true);
    });

    it("is false for a cross-origin initiator, including the same site on another port or scheme", () => {
        expect(isPageRequest({ ...top, url: "https://t.test/x", type: "xmlhttprequest", initiator: "https://router.example" })).toBe(false);
        expect(isPageRequest({ ...top, url: "https://router.example:8443/x", type: "xmlhttprequest", initiator: "https://router.example" })).toBe(false);
        expect(isPageRequest({ ...top, url: "http://router.example/x", type: "xmlhttprequest", initiator: "https://router.example" })).toBe(false);
    });

    it("uses Firefox documentUrl and originUrl when there is no initiator", () => {
        const firefoxSub = { ...top, url: "https://router.example/img.png", type: "image" };
        expect(isPageRequest({ ...firefoxSub, documentUrl: "https://router.example/admin" })).toBe(true);
        expect(isPageRequest({ ...firefoxSub, originUrl: "https://other.test/" })).toBe(false);
    });

    it("is false for a sub-frame, a sub-resource with no usable initiator, and an opaque initiator", () => {
        expect(isPageRequest({ ...top, frameId: 4, type: "sub_frame" })).toBe(false);
        expect(isPageRequest({ ...top, url: "https://router.example/x", type: "image" })).toBe(false);
        expect(isPageRequest({ ...top, url: "https://router.example/x", type: "image", initiator: "null" })).toBe(false);
    });

    it("is false for a proxy challenge that is not a main_frame request", () => {
        expect(isPageRequest({ ...top, type: "xmlhttprequest", isProxy: true, initiator: "https://router.example" })).toBe(false);
    });
});

describe("pageHostOf", () => {
    it("uses a Chromium initiator origin when it is a different host", () => {
        expect(pageHostOf({ ...top, url: "https://tracker.test/p", initiator: "https://site.example" })).toBe("site.example");
    });

    it("uses a Firefox documentUrl when no initiator is given", () => {
        expect(pageHostOf({ ...top, url: "https://tracker.test/p", documentUrl: "https://site.example/page?x=1" })).toBe("site.example");
    });

    it("skips an initiator that does not parse and uses the next candidate", () => {
        expect(pageHostOf({ ...top, url: "https://tracker.test/p", initiator: "null", originUrl: "https://site.example/" })).toBe(
            "site.example"
        );
    });

    it("is null when the page host equals the challenged host", () => {
        expect(pageHostOf({ ...top, initiator: "https://router.example" })).toBeNull();
    });

    it("is null when no candidate parses or none is an http(s) URL", () => {
        expect(pageHostOf({ ...top, initiator: "null" })).toBeNull();
        expect(pageHostOf({ ...top, documentUrl: "file:///home/user/index.html" })).toBeNull();
        expect(pageHostOf({ ...top })).toBeNull();
    });
});

describe("mergeKeyOf", () => {
    it("is equal for the same tab, origin and realm, whatever the path", () => {
        expect(mergeKeyOf({ ...top, requestId: 1 })).toBe(mergeKeyOf({ ...top, requestId: 2, url: "https://router.example/other?q=1" }));
    });

    it("differs for another tab, another origin or another realm", () => {
        const key = mergeKeyOf(top);
        expect(mergeKeyOf({ ...top, tabId: 8 })).not.toBe(key);
        expect(mergeKeyOf({ ...top, url: "http://router.example/admin" })).not.toBe(key);
        expect(mergeKeyOf({ ...top, realm: "Other" })).not.toBe(key);
    });

    it("keys proxy challenges by proxy host, not by the target origin", () => {
        const proxy = { ...top, isProxy: true, challenger: { host: "proxy.example", port: 3128 } };
        expect(mergeKeyOf(proxy)).toBe(mergeKeyOf({ ...proxy, url: "https://other.example/" }));
        expect(mergeKeyOf(proxy)).not.toBe(mergeKeyOf({ ...proxy, challenger: { host: "proxy.example", port: 8080 } }));
        expect(mergeKeyOf(proxy)).not.toBe(mergeKeyOf(top));
    });

    it("treats a missing tab id the same as the same missing tab id, and -1 as no tab", () => {
        expect(mergeKeyOf({ ...top, tabId: -1 })).toBe(mergeKeyOf({ ...top, tabId: undefined }));
        expect(mergeKeyOf({ ...top, tabId: -1 })).not.toBe(mergeKeyOf(top));
    });
});

describe("buildContext", () => {
    const entries: NetworkAuthEntryView[] = [
        { index: 0, title: "t", username: "u", dbName: "db", groupPath: "g", iconImageData: "" }
    ];

    it("fills the context for a top-level challenge", () => {
        const context = buildContext(top, "choose", entries, false);
        expect(context).toEqual({
            kind: "context",
            mode: "choose",
            entries,
            host: "router.example",
            url: "https://router.example/admin",
            realm: "Router",
            isProxy: false,
            proxyHost: null,
            embedded: false,
            pageHost: null,
            rejected: false,
            requestCount: 1,
            saveTarget: null,
            unlocking: false
        });
    });

    it("does not describe the page's own same-origin sub-request as embedded", () => {
        const sameOrigin = buildContext({ ...top, url: "https://router.example/api", type: "xmlhttprequest", initiator: "https://router.example" }, "choose", [], false);
        expect(sameOrigin.embedded).toBe(false);
    });

    it("describes a proxy challenge and an embedded one", () => {
        const proxy = buildContext({ ...top, isProxy: true, challenger: { host: "proxy.example", port: 3128 } }, "choose", [], true);
        expect(proxy.isProxy).toBe(true);
        expect(proxy.proxyHost).toBe("proxy.example:3128");
        expect(proxy.rejected).toBe(true);

        const embedded = buildContext({ ...top, url: "https://t.test/x", type: "image", initiator: "https://site.example" }, "choose", [], false);
        expect(embedded.embedded).toBe(true);
        expect(embedded.pageHost).toBe("site.example");
    });

    it("produces output that parseToDialog accepts", () => {
        const context = buildContext(
            { ...top, url: "https://t.test/" + "a".repeat(5000), realm: "r".repeat(5000), initiator: "https://site.example" },
            "choose",
            entries,
            true
        );
        expect(parseToDialog(JSON.parse(JSON.stringify(context)))).not.toBeNull();
        expect(parseToDialog(context)).toEqual(context);
    });

    it("clips a long URL and realm to the protocol limit", () => {
        const context = buildContext({ ...top, realm: "r".repeat(5000) }, "choose", [], false);
        expect(context.realm).toHaveLength(2048);
    });

    it("never includes a password or other secret in the context", () => {
        const context = buildContext(top, "choose", entries, false);
        expect(JSON.stringify(context)).not.toMatch(/pw-|password/i);
    });
});

describe("centredPosition", () => {
    it("centres the window over the parent and rounds to whole pixels", () => {
        expect(centredPosition({ left: 100, top: 50, width: 1000, height: 800 }, 480, 560)).toEqual({ left: 360, top: 170 });
        expect(centredPosition({ left: 0, top: 0, width: 101, height: 101 }, 480, 560)).toEqual({ left: -189, top: -229 });
        expect(centredPosition({ left: 10, top: 10, width: 1001, height: 801 }, 480, 560)).toEqual({ left: 271, top: 131 });
    });

    it("returns an empty object when the parent or any of its bounds is unknown", () => {
        expect(centredPosition(null, 480, 560)).toEqual({});
        expect(centredPosition({ left: 1, top: 2, width: 3 }, 480, 560)).toEqual({});
        expect(centredPosition({ top: 2, width: 3, height: 4 }, 480, 560)).toEqual({});
    });
});
