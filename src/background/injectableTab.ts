// Decides whether Kee's content scripts can be programmatically injected into a tab with the
// given URL. Kept free of browser APIs so it can be unit tested directly.

// Browsers refuse to inject into their extension stores even though the pages are http(s).
// Matched on the host plus the path prefix so that other pages on the same hosts still work.
const restrictedStorePages: { host: string; pathPrefix: string }[] = [
    { host: "chromewebstore.google.com", pathPrefix: "/" },
    { host: "chrome.google.com", pathPrefix: "/webstore" },
    { host: "microsoftedge.microsoft.com", pathPrefix: "/addons" }
];

export function isInjectableTabUrl(url: string | undefined | null): boolean {
    if (!url) return false;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch (e) {
        return false;
    }

    // Only http(s) pages are candidates. Everything else (chrome://, edge://, about:, data:,
    // extension pages, file: and so on) is either restricted or not needed.
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

    const restricted = restrictedStorePages.some(
        store => parsed.hostname === store.host && parsed.pathname.startsWith(store.pathPrefix)
    );
    return !restricted;
}
