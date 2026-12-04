// Pure helpers that turn a browser auth challenge into what the chooser window shows (no kee import,
// no chrome globals). Everything here is derived from the challenge details; no credentials.
import punycode from "punycode/";
import {
    NETWORK_AUTH_MAX_TEXT,
    type NetworkAuthContext,
    type NetworkAuthDialogMode,
    type NetworkAuthEntryView
} from "../common/networkAuthMessages";

// The subset of chrome.webRequest.OnAuthRequiredDetails (plus Firefox's initiator fields) used here.
export interface ChallengeDetails {
    requestId: string | number;
    url: string;
    realm?: string;
    isProxy?: boolean;
    challenger?: { host?: string; port?: number };
    frameId: number;
    type?: string;
    tabId?: number;
    // Chromium: origin of the initiator, or the string "null" for opaque origins.
    initiator?: string;
    // Firefox: URL of the page that initiated the request, and of the document that made it.
    originUrl?: string;
    documentUrl?: string;
}

function parseUrl(value: string | undefined): URL | null {
    if (typeof value !== "string" || value === "") return null;
    try {
        return new URL(value);
    } catch {
        return null;
    }
}

// Host, with the hostname converted to Unicode, and ":port" only when the URL has an explicit port.
// "" when the URL is invalid.
export function displayHost(url: string): string {
    const parsed = parseUrl(url);
    if (!parsed) return "";
    const host = punycode.toUnicode(parsed.hostname);
    return parsed.port ? host + ":" + parsed.port : host;
}

// The URL without its query and fragment, with the hostname shown in Unicode. "" when invalid.
export function displayUrl(url: string): string {
    const parsed = parseUrl(url);
    const host = displayHost(url);
    if (!parsed || host === "") return "";
    return parsed.protocol + "//" + host + parsed.pathname;
}

// The proxy's host[:port] (":port" only when the port is a positive number), or null when this is
// not a proxy challenge or the challenger has no host.
export function proxyHostOf(details: ChallengeDetails): string | null {
    if (!details.isProxy) return null;
    const challenger = details.challenger;
    if (!challenger?.host) return null;
    const port = challenger.port;
    return typeof port === "number" && port > 0 ? challenger.host + ":" + port : challenger.host;
}

// True unless the challenge comes from the top-level document itself.
export function isEmbedded(details: ChallengeDetails): boolean {
    return !(details.frameId === 0 && details.type === "main_frame");
}

// True for the top-level page itself: a main_frame request in frame 0, or a frame-0 request whose
// initiator has exactly the same origin as the request URL (the page's own XHR or fetch). Proxy
// challenges count only when the request is a main_frame request. Sub-frames never count.
export function isPageRequest(details: ChallengeDetails): boolean {
    if (details.frameId !== 0) return false;
    if (details.isProxy) return details.type === "main_frame";
    if (details.type === "main_frame") return true;
    const target = parseUrl(details.url);
    if (!target) return false;
    for (const candidate of [details.initiator, details.documentUrl, details.originUrl]) {
        const parsed = parseUrl(candidate);
        if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) continue;
        return parsed.origin === target.origin;
    }
    return false;
}

// Display host of the page or document that made the request. Uses the first of initiator,
// documentUrl and originUrl that parses as an http(s) URL. Null when none does, or when that host is
// the same as the challenged host.
export function pageHostOf(details: ChallengeDetails): string | null {
    const candidates = [details.initiator, details.documentUrl, details.originUrl];
    for (const candidate of candidates) {
        const parsed = parseUrl(candidate);
        if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) continue;
        const host = displayHost(candidate);
        return host === displayHost(details.url) ? null : host;
    }
    return null;
}

function tabOf(details: ChallengeDetails): number | null {
    return typeof details.tabId === "number" && details.tabId >= 0 ? details.tabId : null;
}

// Key for parallel identical challenges: same tab, same origin (or same proxy), same realm.
export function mergeKeyOf(details: ChallengeDetails): string {
    const parsed = parseUrl(details.url);
    const scope = details.isProxy
        ? "proxy|" + (proxyHostOf(details) ?? "")
        : parsed
          ? parsed.origin
          : "invalid|" + details.url;
    return JSON.stringify([tabOf(details), scope, details.realm ?? ""]);
}

function clip(value: string): string {
    return value.length > NETWORK_AUTH_MAX_TEXT ? value.slice(0, NETWORK_AUTH_MAX_TEXT) : value;
}

// The context the chooser window receives. Long strings are clipped to the protocol limit so that
// the message always passes parseToDialog.
export function buildContext(
    details: ChallengeDetails,
    mode: NetworkAuthDialogMode,
    entries: NetworkAuthEntryView[],
    rejected: boolean
): NetworkAuthContext {
    return {
        kind: "context",
        mode,
        entries,
        host: clip(displayHost(details.url)),
        url: clip(displayUrl(details.url)),
        realm: clip(details.realm ?? ""),
        isProxy: details.isProxy === true,
        proxyHost: proxyHostOf(details),
        // Not isEmbedded: the page's own same-origin sub-requests are not embedded content.
        embedded: !isPageRequest(details),
        pageHost: pageHostOf(details),
        rejected,
        requestCount: 1,
        saveTarget: null,
        unlocking: false
    };
}

export interface WindowBounds {
    left?: number;
    top?: number;
    width?: number;
    height?: number;
}

// Position that centres a width x height window over the parent. {} when the parent's bounds are
// unknown. Rounds to whole pixels and does not clamp to the screen.
export function centredPosition(
    parent: WindowBounds | null,
    width: number,
    height: number
): { left?: number; top?: number } {
    if (
        !parent ||
        typeof parent.left !== "number" ||
        typeof parent.top !== "number" ||
        typeof parent.width !== "number" ||
        typeof parent.height !== "number"
    ) {
        return {};
    }
    return {
        left: Math.round(parent.left + (parent.width - width) / 2),
        top: Math.round(parent.top + (parent.height - height) / 2)
    };
}
