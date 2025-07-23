// RP ID validation for a page origin (plan section 8.2). Pure: the public suffix list is passed in,
// so this module does not load the list itself.
//
// Every refusal is a fall-through to the browser's own implementation. The function is total: any
// unexpected input or a throwing list yields { fallthrough: "bad-input" }.

import { RP_ID_MAX_LENGTH } from "./constants";
import { FallthroughReason } from "./errors";

// The subset of @gorhill/publicsuffixlist used here. Both methods return "" (or null) when there is
// no answer, which is how that library reports it.
export interface PublicSuffixLookup {
    getPublicSuffix(hostname: string): string | null | undefined;
    getDomain(hostname: string): string | null | undefined;
}

export type RpIdResult = { rpId: string } | { fallthrough: FallthroughReason };

const RP_ID_SYNTAX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOOPBACK_IPV4 = /^127\.\d+\.\d+\.\d+$/;

interface OriginFacts {
    protocol: string;
    host: string;
    userinfo: boolean;
}

function readOrigin(origin: URL): OriginFacts | null {
    try {
        const { protocol, hostname, username, password } = origin;
        if (typeof protocol !== "string" || typeof hostname !== "string") return null;
        return { protocol, host: hostname, userinfo: Boolean(username || password) };
    } catch {
        return null;
    }
}

function isLocalHost(host: string): boolean {
    return host === "localhost" || host.endsWith(".localhost") || LOOPBACK_IPV4.test(host) || host === "[::1]";
}

function isSecureOrigin(facts: OriginFacts): boolean {
    if (facts.protocol === "https:") return true;
    return facts.protocol === "http:" && isLocalHost(facts.host);
}

function isIpLiteral(host: string): boolean {
    return host.startsWith("[") || IPV4_LITERAL.test(host);
}

function isSuffixOfHost(host: string, candidate: string): boolean {
    return host === candidate || host.endsWith("." + candidate);
}

function isPublicSuffix(host: string, psl: PublicSuffixLookup): boolean {
    return psl.getPublicSuffix(host) === host;
}

// The checks that apply when the RP ID is a parent domain, or the host itself is a public suffix.
function checkRegistrableParent(candidate: string, psl: PublicSuffixLookup): RpIdResult {
    if (candidate === "localhost") return { rpId: candidate };
    if (!candidate.includes(".")) return { fallthrough: FallthroughReason.SingleLabel };
    if (psl.getPublicSuffix(candidate) === candidate) return { fallthrough: FallthroughReason.PublicSuffix };
    if (!psl.getDomain(candidate)) return { fallthrough: FallthroughReason.NoRegistrableDomain };
    return { rpId: candidate };
}

function checkCandidate(host: string, candidate: string, psl: PublicSuffixLookup): RpIdResult {
    if (candidate !== "localhost" && !candidate.includes(".")) {
        return { fallthrough: FallthroughReason.SingleLabel };
    }
    if (candidate === host && !isPublicSuffix(host, psl)) return { rpId: candidate };
    return checkRegistrableParent(candidate, psl);
}

function validateFacts(facts: OriginFacts, requested: unknown, psl: PublicSuffixLookup): RpIdResult {
    if (facts.userinfo) return { fallthrough: FallthroughReason.Userinfo };
    if (!isSecureOrigin(facts)) return { fallthrough: FallthroughReason.Insecure };
    if (isIpLiteral(facts.host)) return { fallthrough: FallthroughReason.IpHost };
    const candidate = requested ?? facts.host;
    if (typeof candidate !== "string") return { fallthrough: FallthroughReason.Syntax };
    if (candidate.length === 0 || candidate.length > RP_ID_MAX_LENGTH) return { fallthrough: FallthroughReason.Length };
    if (!RP_ID_SYNTAX.test(candidate)) return { fallthrough: FallthroughReason.Syntax };
    if (!isSuffixOfHost(facts.host, candidate)) return { fallthrough: FallthroughReason.NotASuffix };
    return checkCandidate(facts.host, candidate, psl);
}

// `origin` is the page's URL (its origin is derived from it). `requested` is rp.id as supplied, or
// null/undefined when the page did not set one. Related origin requests are not handled (WP9).
export function validateRpId(origin: URL, requested: string | null, psl: PublicSuffixLookup): RpIdResult {
    try {
        const facts = readOrigin(origin);
        if (!facts) return { fallthrough: FallthroughReason.BadInput };
        return validateFacts(facts, requested, psl);
    } catch {
        return { fallthrough: FallthroughReason.BadInput };
    }
}
