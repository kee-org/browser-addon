import { KeeURL } from "../common/KeeURL";

// The subset of chrome.webRequest.OnAuthRequiredDetails (and Firefox's extra
// initiator fields, which @types/chrome does not model) that the trust decision needs.
export interface NetworkAuthTrustDetails {
    url: string;
    frameId: number;
    type?: string;
    isProxy?: boolean;
    // Chrome: origin that initiated the request, or the string "null" for opaque origins.
    initiator?: string;
    // Firefox: URL of the page that initiated the request.
    originUrl?: string;
    // Firefox: URL of the document that made the request.
    documentUrl?: string;
}

export interface NetworkAuthTrustDecision {
    allowed: boolean;
    // Short, non-sensitive reason for logging. Never includes URLs or credentials.
    reason: string;
}

// Returns a comparable key for the site (registrable domain, or the exact host when there
// is no registrable domain such as for IP addresses and "localhost"). Returns null when the
// input is not an http(s) URL we can reason about.
function siteKeyOf(urlStr: string | undefined): string | null {
    if (typeof urlStr !== "string" || urlStr.length === 0) return null;
    let parsed: URL;
    try {
        parsed = new URL(urlStr);
    } catch (e) {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const keeUrl = KeeURL.fromString(parsed.href);
    if (!keeUrl) return null;
    const key = keeUrl.domain || keeUrl.url.hostname;
    return key ? key.toLowerCase() : null;
}

/**
 * Decides whether Kee may automatically supply (submit) HTTP/proxy credentials for an
 * onAuthRequired challenge without asking the user. When this returns false, the caller
 * must fall back to the "ask the user" dialog.
 *
 * Rules:
 *  (a) any challenge not raised by the top frame (frameId !== 0) is never auto-submitted,
 *      including proxy challenges, which then go to the dialog.
 *  (b) proxy challenges in the top frame are allowed: the credentials go to the
 *      user-configured proxy, not to a page-chosen origin, so the cross-site check is skipped.
 *  (c) for origin challenges in the top frame, if the request has an initiator (Chrome
 *      `initiator`, or Firefox `originUrl` / `documentUrl`) on a different site from the
 *      challenged URL, it is not auto-submitted. A top-level navigation with no initiator
 *      (typically a typed or bookmarked URL) is allowed.
 *  (d) if the initiator is present but cannot be interpreted (malformed, opaque "null",
 *      non-http scheme) or the challenged URL itself is malformed, the decision is false.
 *  (e) a non-main_frame request with no determinable initiator is not auto-submitted.
 */
export function networkAuthTrustDecision(details: NetworkAuthTrustDetails): NetworkAuthTrustDecision {
    const deny = (reason: string): NetworkAuthTrustDecision => ({ allowed: false, reason });
    const allow = (reason: string): NetworkAuthTrustDecision => ({ allowed: true, reason });

    if (!details || typeof details !== "object") return deny("no request details");
    if (details.frameId !== 0) return deny("challenge not raised by the top frame");
    if (details.isProxy) return allow("proxy challenge in top frame");

    const challengedSite = siteKeyOf(details.url);
    if (!challengedSite) return deny("challenged URL could not be interpreted");

    const isMainFrameRequest = details.type === "main_frame";
    const initiatorStr = details.initiator ?? details.originUrl ?? details.documentUrl;

    if (initiatorStr === undefined || initiatorStr === null || initiatorStr === "") {
        return isMainFrameRequest
            ? allow("top-level navigation without initiator")
            : deny("sub-resource request with unknown initiator");
    }

    const initiatorSite = siteKeyOf(initiatorStr);
    if (!initiatorSite) return deny("initiator could not be interpreted");
    if (initiatorSite !== challengedSite) return deny("cross-site initiator");

    return allow("same-site initiator");
}

export function canAutoSubmitNetworkAuth(details: NetworkAuthTrustDetails): boolean {
    return networkAuthTrustDecision(details).allowed;
}
