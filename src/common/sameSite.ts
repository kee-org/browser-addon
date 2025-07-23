import { KeeURL } from "./KeeURL";

// Parses only absolute http(s) URLs. KeeURL.fromString would accept schemeless input and would
// turn browser-internal URLs such as chrome://extensions into a host, so it is not used here.
export function parseWebUrl(url: string | null | undefined): URL | null {
    if (typeof url !== "string" || url.length === 0) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        return parsed.hostname ? parsed : null;
    } catch (e) {
        return null;
    }
}

// Identifies the site a URL belongs to: the registrable domain (eTLD+1) when there is one,
// otherwise the exact hostname (IP addresses, localhost, intranet names). Scheme and port are
// ignored, following the usual web definition of "site".
export function siteKey(url: string | null | undefined): string | null {
    const parsed = parseWebUrl(url);
    if (!parsed) return null;
    const kurl = KeeURL.fromString(parsed.href);
    return kurl?.domainOrIPAddress || parsed.hostname;
}

export function sameSite(urlA: string | null | undefined, urlB: string | null | undefined): boolean {
    const keyA = siteKey(urlA);
    return keyA !== null && keyA === siteKey(urlB);
}

// Host for showing where a URL came from, including any non-default port. Returns null when the
// URL is missing or is not an http(s) URL.
export function siteLabel(url: string | null | undefined): string | null {
    return parseWebUrl(url)?.host ?? null;
}
