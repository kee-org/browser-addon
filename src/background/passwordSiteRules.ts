/*
  Finds the password rules that apply to a site, for the generator's "Suitable for <host>" entry.
  Two sources, page-supplied winning: the `passwordrules` attribute of the password field the user
  generates for (passed in by the panel), and Apple's dataset by host (src/common/siteData).

  Background only. The dataset must not be imported into src/page code.
*/
import { MAX_PASSWORD_RULES_LENGTH, parsePasswordRules } from "../common/passwordRules";
import { passwordRulesFor } from "../common/siteData";
import { profileFromRules, summarizePasswordRules, type PasswordRulesSummary } from "../common/passwordRulesProfile";
import type { CustomPasswordProfile } from "../common/model/KPRPCDTOs";

export interface SiteRules {
    source: "site-data" | "page-attribute";
    rulesText: string;
    host: string;
}

export interface SiteRulesProfile {
    host: string;
    profile: CustomPasswordProfile;
    summary: PasswordRulesSummary;
}

/** The host of an http or https URL, or null for anything else (including about: and file: URLs). */
export function hostnameOf(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
        return parsed.hostname || null;
    } catch {
        return null;
    }
}

/**
 * The rules for a URL: the page's rules text when one is supplied, otherwise Apple's rules for the
 * host. Null when there are no rules, or when the rules that were chosen do not parse (a page's
 * garbage attribute gives null, and does not fall back to the dataset).
 */
export function siteRulesFor(url: string, pageRulesText?: string | null): SiteRules | null {
    const host = hostnameOf(url);
    if (!host) return null;

    let source: SiteRules["source"];
    let rulesText: string;
    if (typeof pageRulesText === "string" && pageRulesText.trim() !== "") {
        // The page's attribute is untrusted and only parsed. An over-long value is refused, not truncated,
        // because a cut-off rule can change the meaning of the rest.
        if (pageRulesText.length > MAX_PASSWORD_RULES_LENGTH) return null;
        source = "page-attribute";
        rulesText = pageRulesText;
    } else {
        const fromDataset = passwordRulesFor(host);
        if (!fromDataset) return null;
        source = "site-data";
        rulesText = fromDataset;
    }

    return parsePasswordRules(rulesText) ? { source, rulesText, host } : null;
}

/** The profile to send to the server and the summary to show, for a URL's rules, or null. */
export function siteRulesProfile(url: string, pageRulesText?: string | null): SiteRulesProfile | null {
    const siteRules = siteRulesFor(url, pageRulesText);
    if (!siteRules) return null;
    const rules = parsePasswordRules(siteRules.rulesText);
    if (!rules) return null;
    return {
        host: siteRules.host,
        profile: profileFromRules(rules),
        summary: summarizePasswordRules(rules)
    };
}
