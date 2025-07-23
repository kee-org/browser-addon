import { describe, expect, it } from "vitest";
import { hintsAgree, originOfSender, tabIsForegroundAndFocused } from "../../background/passkeys/senderContext";

const ID = "keeid";
const good = (url = "https://login.example.com/path?q=1#frag") => ({
    id: ID,
    url,
    frameId: 0,
    documentId: "doc-1",
    documentLifecycle: "active",
    tab: { id: 7, windowId: 3, active: true }
});

describe("originOfSender (SI-1, F-06, F-17)", () => {
    it("SI-1: derives the origin from the browser-reported URL, dropping path, query and fragment", () => {
        expect(originOfSender(good(), ID)).toEqual({ tabId: 7, windowId: 3, documentId: "doc-1", origin: "https://login.example.com" });
    });

    it("SI-1: keeps a non-default port and accepts localhost over http", () => {
        expect(originOfSender(good("http://localhost:3000/x"), ID)?.origin).toBe("http://localhost:3000");
    });

    it("F-06: only frame 0 is handled", () => {
        expect(originOfSender({ ...good(), frameId: 1 }, ID)).toBeNull();
        expect(originOfSender({ ...good(), frameId: undefined }, ID)).toBeNull();
    });

    it("F-17: a document that is not active (prerendered, frozen, bfcache) falls through", () => {
        expect(originOfSender({ ...good(), documentLifecycle: "prerender" }, ID)).toBeNull();
        expect(originOfSender({ ...good(), documentLifecycle: "frozen" }, ID)).toBeNull();
        expect(originOfSender({ ...good(), documentLifecycle: "active" }, ID)).not.toBeNull();
    });

    it("SI-1: a message from another extension id falls through", () => {
        expect(originOfSender(good(), "someone-else")).toBeNull();
    });

    it("SI-1: a sender without a tab falls through", () => {
        expect(originOfSender({ ...good(), tab: undefined }, ID)).toBeNull();
    });

    it.each([
        ["about:blank"],
        ["data:text/html,hi"],
        ["blob:https://login.example.com/abc"],
        ["file:///tmp/x.html"],
        ["chrome-extension://keeid/dist/popup/index.html"],
        ["javascript:alert(1)"]
    ])("SI-1: non-http(s) URL %s falls through", url => {
        expect(originOfSender(good(url), ID)).toBeNull();
    });

    it("SI-1: userinfo in the URL falls through", () => {
        expect(originOfSender(good("https://user:pw@login.example.com/"), ID)).toBeNull();
    });

    it("SI-1: an opaque origin reported by the browser (\"null\") disagrees with the URL and falls through", () => {
        expect(originOfSender({ ...good(), origin: "null" }, ID)).toBeNull();
        expect(originOfSender({ ...good(), origin: "https://login.example.com" }, ID)).not.toBeNull();
    });

    it("SI-1: a missing or unparsable URL falls through", () => {
        expect(originOfSender({ ...good(), url: undefined }, ID)).toBeNull();
        expect(originOfSender({ ...good(), url: "not a url" }, ID)).toBeNull();
        expect(originOfSender(undefined, ID)).toBeNull();
    });
});

describe("hintsAgree and tabIsForegroundAndFocused (SI-1: hints only restrict)", () => {
    const hints = { docOrigin: "https://login.example.com", focused: true, visible: true, isTop: true, prerendering: false };

    it("SI-1: hints that agree with the browser origin pass", () => {
        expect(hintsAgree("https://login.example.com", hints)).toBe(true);
    });

    it("SI-1: a docOrigin that disagrees with the browser origin falls through", () => {
        expect(hintsAgree("https://login.example.com", { ...hints, docOrigin: "https://evil.example.com" })).toBe(false);
    });

    it("F-06: a hint saying the document is not the top frame falls through", () => {
        expect(hintsAgree("https://login.example.com", { ...hints, isTop: false })).toBe(false);
    });

    it("F-17: a prerendering document falls through", () => {
        expect(hintsAgree("https://login.example.com", { ...hints, prerendering: true })).toBe(false);
    });

    it("9.2: an unfocused or hidden document, or an inactive tab, falls through", () => {
        expect(tabIsForegroundAndFocused(good(), hints)).toBe(true);
        expect(tabIsForegroundAndFocused(good(), { ...hints, focused: false })).toBe(false);
        expect(tabIsForegroundAndFocused(good(), { ...hints, visible: false })).toBe(false);
        expect(tabIsForegroundAndFocused({ ...good(), tab: { id: 7, active: false } }, hints)).toBe(false);
    });
});
