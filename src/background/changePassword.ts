// Finds the change-password page for an entry's site. Apple's dataset is checked first (no network
// request). Otherwise Kee requests /.well-known/change-password from the site. Nothing here sends
// credentials.
import { changePasswordUrlFor } from "../common/siteData";
import { utils } from "../common/utils";

export const CHANGE_PASSWORD_PATH = "/.well-known/change-password";
// A path that should never exist. If the site answers it with 2xx, the change-password probe proves nothing.
export const NEGATIVE_PROBE_PATH =
    "/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200";
export const PROBE_TIMEOUT_MS = 5000;
export const FAILURE_TTL_MS = 10 * 60 * 1000;
export const MAX_CACHED_ORIGINS = 200;

export interface ChangePasswordResult {
    changePasswordUrl: string | null;
}

export interface ProbeDeps {
    fetch: (url: string, init: RequestInit) => Promise<Response>;
    now: () => number;
    timeoutMs: number;
}

export interface ChangePasswordProber {
    /** The https URL of the site's change-password page, or null. */
    find(hostname: string): Promise<string | null>;
}

// IPv4 literals, IPv6 literals and hosts with no registrable domain (such as localhost) have no
// "site" beyond the exact host.
function hasNoRegistrableDomain(host: string): boolean {
    if (/^[\d.]+$/.test(host) || host.includes(":")) return true;
    try {
        return !utils.psl.getDomain(host);
    } catch (e) {
        return true;
    }
}

function registrableDomain(host: string): string | null {
    try {
        return utils.psl.getDomain(host) || null;
    } catch (e) {
        return null;
    }
}

export function isSameSite(hostA: string, hostB: string): boolean {
    if (hostA === hostB) return true;
    if (hasNoRegistrableDomain(hostA) || hasNoRegistrableDomain(hostB)) return false;
    const domain = registrableDomain(hostA);
    return domain !== null && domain === registrableDomain(hostB);
}

/**
 * Creates a prober with its own cache. Fetch, the clock and the timeout are injectable so the
 * logic can be tested without a network.
 */
export function createChangePasswordProber(deps: Partial<ProbeDeps> = {}): ChangePasswordProber {
    const fetchFn = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
    const now = deps.now ?? (() => Date.now());
    const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;

    // Successes are kept until the background page is replaced. Failures expire after FAILURE_TTL_MS.
    // A Map keeps insertion order, so the oldest entry is the first key.
    const cache = new Map<string, { value: string | null; expiresAt: number }>();
    const inFlight = new Map<string, Promise<string | null>>();

    function remember(key: string, value: string | null, expiresAt: number) {
        cache.delete(key);
        cache.set(key, { value, expiresAt });
        while (cache.size > MAX_CACHED_ORIGINS) {
            cache.delete(cache.keys().next().value);
        }
    }

    // Returns the final response (after redirects). Only the status and final URL are used, so the
    // body is discarded without being read.
    async function get(url: string): Promise<{ ok: boolean; finalUrl: string }> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetchFn(url, {
                method: "GET",
                redirect: "follow",
                credentials: "omit",
                referrerPolicy: "no-referrer",
                cache: "no-store",
                signal: controller.signal
            });
            try {
                response.body?.cancel().catch(() => undefined);
            } catch (e) {
                // Nothing to release
            }
            return { ok: response.ok, finalUrl: response.url || url };
        } finally {
            clearTimeout(timer);
        }
    }

    async function probeOrigin(hostname: string): Promise<string | null> {
        const origin = "https://" + hostname;

        const negative = await get(origin + NEGATIVE_PROBE_PATH);
        if (negative.ok) return null; // The site answers 200 to everything.

        const wellKnown = await get(origin + CHANGE_PASSWORD_PATH);
        if (!wellKnown.ok) return null;

        let finalUrl: URL;
        try {
            finalUrl = new URL(wellKnown.finalUrl);
        } catch (e) {
            return null;
        }
        if (finalUrl.protocol !== "https:") return null;
        if (!isSameSite(finalUrl.hostname, hostname)) return null;
        // Some sites redirect every missing page to the homepage. Then both probes end at the same URL.
        if (finalUrl.href === new URL(negative.finalUrl).href) return null;
        return finalUrl.href;
    }

    async function find(hostname: string): Promise<string | null> {
        const key = hostname.toLowerCase();
        const cached = cache.get(key);
        if (cached) {
            if (cached.expiresAt > now()) return cached.value;
            cache.delete(key);
        }
        const pending = inFlight.get(key);
        if (pending) return pending;

        const lookup = probeOrigin(key)
            .catch(() => null) // Network errors and timeouts count as "no page found".
            .then(value => {
                remember(key, value, value ? Infinity : now() + FAILURE_TTL_MS);
                return value;
            })
            .finally(() => inFlight.delete(key));
        inFlight.set(key, lookup);
        return lookup;
    }

    return { find };
}

const defaultProber = createChangePasswordProber();

/** The http(s) hostname of an entry URL, or null when the URL cannot be used. */
export function hostnameForEntryUrl(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.hostname;
    } catch (e) {
        // Not a URL
    }
    return null;
}

/** Answers the popup's request for the change-password page of an entry URL. */
export async function findChangePasswordUrl(
    entryUrl: string,
    prober: ChangePasswordProber = defaultProber
): Promise<ChangePasswordResult> {
    const hostname = hostnameForEntryUrl(entryUrl);
    if (!hostname) return { changePasswordUrl: null };

    const appleUrl = changePasswordUrlFor(hostname);
    if (appleUrl) return { changePasswordUrl: appleUrl };
    return { changePasswordUrl: await prober.find(hostname) };
}
