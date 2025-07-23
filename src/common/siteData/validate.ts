// Turns the two raw Apple quirks files into the committed appleQuirks.json, dropping entries that
// are not usable and reporting why. This module is pure apart from the public suffix list, so it
// runs in the update script (Node) and in unit tests alike.
import publicSuffixList from "@gorhill/publicsuffixlist";
import { pslData } from "../PublicSuffixListData";
import { parsePasswordRules } from "../passwordRules";

export const APPLE_SOURCE_URL = "https://github.com/apple/password-manager-resources";
export const APPLE_LICENSE = "MIT, Copyright (c) Apple Inc. (see NOTICE.md)";

/** The committed data file. Keys are sorted, and the JSON is compact. */
export interface AppleQuirks {
    source: string;
    commit: string;
    license: string;
    /** Domain -> Password Rules string, as parsed by parsePasswordRules. */
    passwordRules: Record<string, string>;
    /** Domain -> https URL of the change-password page. */
    changePasswordUrls: Record<string, string>;
}

export interface DroppedEntry {
    domain: string;
    reason: string;
}

export interface DatasetReport {
    kept: number;
    dropped: DroppedEntry[];
}

export interface BuildReport {
    passwordRules: DatasetReport;
    changePasswordUrls: DatasetReport;
}

/** The input is not the shape the upstream files are known to have. Fatal, unlike dropped entries. */
export class SiteDataShapeError extends Error {}

const COMMIT = /^[0-9a-f]{40}$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IP_LITERAL = /^\d+(\.\d+)*$/;

let pslReady = false;

/**
 * The registrable domain of an ASCII hostname, using the bundled public suffix list (the same data
 * and library as utils.psl). The list is parsed here rather than through utils.ts because that
 * module imports 'punycode/', which the script runner (esno/tsx) cannot resolve. IDN rules are
 * converted with the URL parser, which gives the same ASCII form as punycode.toASCII.
 */
function registrableDomain(hostname: string): string | null {
    if (!pslReady) {
        publicSuffixList.parse(pslData, host => {
            try {
                return new URL("http://" + host).hostname;
            } catch {
                return host;
            }
        });
        pslReady = true;
    }
    return publicSuffixList.getDomain(hostname);
}

/** Returns why a domain key is unusable, or null if it is a lowercase hostname or registrable domain. */
export function domainKeyProblem(key: string): string | null {
    if (key.length > 253 || !HOSTNAME.test(key)) return "not a lowercase hostname";
    if (IP_LITERAL.test(key)) return "IP address";
    if (!registrableDomain(key)) return "public suffix (or unknown TLD)";
    return null;
}

/** Returns why a change-password URL is unusable for a domain, or null if it is acceptable. */
export function changePasswordUrlProblem(domain: string, value: string): string | null {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return "unparseable URL";
    }
    if (url.protocol !== "https:") return "not https";
    if (url.username || url.password) return "URL contains credentials";
    if (url.hostname !== domain && !url.hostname.endsWith("." + domain)) {
        return "URL host is not the domain or a subdomain of it";
    }
    return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortedKeys(obj: Record<string, unknown>): string[] {
    return Object.keys(obj).sort();
}

function buildPasswordRules(input: unknown): { rules: Record<string, string>; report: DatasetReport } {
    if (!isPlainObject(input)) throw new SiteDataShapeError("password-rules.json is not a JSON object");
    const rules: Record<string, string> = {};
    const report: DatasetReport = { kept: 0, dropped: [] };
    for (const domain of sortedKeys(input)) {
        const entry = input[domain];
        if (!isPlainObject(entry)) {
            throw new SiteDataShapeError(`password-rules.json entry ${domain} is not an object`);
        }
        const text = entry["password-rules"];
        if (typeof text !== "string") {
            throw new SiteDataShapeError(`password-rules.json entry ${domain} has no password-rules string`);
        }
        const keyProblem = domainKeyProblem(domain);
        if (keyProblem) {
            report.dropped.push({ domain, reason: keyProblem });
            continue;
        }
        if (entry["exact-domain-match-only"] === true) {
            report.dropped.push({ domain, reason: "exact-domain-match-only is not supported" });
            continue;
        }
        if (!parsePasswordRules(text)) {
            report.dropped.push({ domain, reason: "rules string does not parse" });
            continue;
        }
        rules[domain] = text;
        report.kept++;
    }
    return { rules, report };
}

function buildChangePasswordUrls(input: unknown): { urls: Record<string, string>; report: DatasetReport } {
    if (!isPlainObject(input)) {
        throw new SiteDataShapeError("change-password-URLs.json is not a JSON object");
    }
    const urls: Record<string, string> = {};
    const report: DatasetReport = { kept: 0, dropped: [] };
    for (const domain of sortedKeys(input)) {
        const value = input[domain];
        if (typeof value !== "string") {
            throw new SiteDataShapeError(`change-password-URLs.json entry ${domain} is not a string`);
        }
        const keyProblem = domainKeyProblem(domain);
        if (keyProblem) {
            report.dropped.push({ domain, reason: keyProblem });
            continue;
        }
        const urlProblem = changePasswordUrlProblem(domain, value);
        if (urlProblem) {
            report.dropped.push({ domain, reason: urlProblem });
            continue;
        }
        urls[domain] = value;
        report.kept++;
    }
    return { urls, report };
}

/**
 * Validates both raw upstream files and builds the committed data. Throws SiteDataShapeError when the
 * input is not the expected shape, or when a dataset ends up empty (which would mean the upstream
 * format changed). Individual bad entries are dropped and listed in the report.
 */
export function buildAppleQuirks(
    raw: { passwordRules: unknown; changePasswordUrls: unknown },
    commit: string
): { data: AppleQuirks; report: BuildReport } {
    if (!COMMIT.test(commit)) throw new SiteDataShapeError(`commit is not a 40-character SHA: ${commit}`);
    const passwordRules = buildPasswordRules(raw.passwordRules);
    const changePasswordUrls = buildChangePasswordUrls(raw.changePasswordUrls);
    if (passwordRules.report.kept === 0) throw new SiteDataShapeError("no usable password rules");
    if (changePasswordUrls.report.kept === 0) throw new SiteDataShapeError("no usable change-password URLs");
    return {
        data: {
            source: APPLE_SOURCE_URL,
            commit,
            license: APPLE_LICENSE,
            passwordRules: passwordRules.rules,
            changePasswordUrls: changePasswordUrls.urls
        },
        report: { passwordRules: passwordRules.report, changePasswordUrls: changePasswordUrls.report }
    };
}

/** Compact, deterministic JSON with a trailing newline. */
export function serializeAppleQuirks(data: AppleQuirks): string {
    return JSON.stringify(data) + "\n";
}
