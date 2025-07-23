// KeePassRPC matches entries on host and port and ignores the URL scheme, so an entry
// saved only for https:// is returned for http:// pages of the same host. Automatic
// fill and submit must not use such an entry on an http page, in case the page was
// served by a network attacker (SSL stripping, captive portal) rather than the real site.

function parseUrl(value: string | undefined | null): URL | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
        return new URL(trimmed);
    } catch (e) {
        return null;
    }
}

// True only when the page is served over http: and the entry has at least one URL and
// every URL it has is https:. An entry with any non-https URL, or with no URLs, is not affected.
export function httpsEntryOnHttpPage(
    pageUrl: string | undefined | null,
    entryUrls: readonly (string | undefined | null)[] | undefined | null
): boolean {
    const page = parseUrl(pageUrl);
    if (!page || page.protocol !== "http:") return false;

    const urls = (entryUrls || []).filter(u => typeof u === "string" && u.trim() !== "");
    if (urls.length === 0) return false;

    return urls.every(u => parseUrl(u)?.protocol === "https:");
}
