import { describe, expect, it } from "vitest";
import { isInjectableTabUrl } from "../background/injectableTab";

describe("isInjectableTabUrl", () => {
    it.each([
        ["https://www.kee.pm/examplePage?param=whatever", true, "normal https page"],
        ["http://localhost:8080/login", true, "normal http page"],
        ["https://app.kee.pm/", true, "Kee Vault page"],
        ["https://chromewebstore.google.com/detail/some-extension/abcdef", false, "Chrome Web Store (new host)"],
        ["https://chromewebstore.google.com/", false, "Chrome Web Store root"],
        ["https://chrome.google.com/webstore/detail/x/y", false, "Chrome Web Store (legacy host)"],
        ["https://chrome.google.com/", true, "chrome.google.com outside the store path"],
        ["https://microsoftedge.microsoft.com/addons/detail/x", false, "Edge Add-ons store"],
        ["https://microsoftedge.microsoft.com/", true, "Microsoft Edge site outside the add-ons path"],
        ["chrome://settings/passwords", false, "chrome:// internal page"],
        ["edge://settings/", false, "edge:// internal page"],
        ["about:blank", false, "about:blank"],
        ["about:preferences", false, "about: page"],
        ["chrome-extension://abcdefghijklmnop/popup.html", false, "another extension's page"],
        ["moz-extension://1234/popup.html", false, "Firefox extension page"],
        ["file:///home/user/page.html", false, "file: URL (not needed)"],
        ["data:text/html,<p>hi</p>", false, "data: URL"],
        ["not a url", false, "unparseable string"],
        ["", false, "empty string"],
        [undefined, false, "undefined url (tab without a url)"],
        [null, false, "null url"]
    ])("%s -> %s (%s)", (url, expected) => {
        expect(isInjectableTabUrl(url as string | undefined)).toBe(expected);
    });
});
