// Turns the background's context into the rows the consent window shows (PASSKEYS_PLAN 11.2, 6.7,
// F-19). Pure. Every string from the page or the server is sanitised here as well as in the
// background, and no UUID, credential id or file path is copied into any row (SI-9).

import { formatCreatedAt, isParentDomain } from "./passkeyConsentState";
import { sanitiseForDisplay } from "./sanitise";
import type { ContextMessage } from "./passkeyConsentSession";
import { Op } from "../passkeys/messages";

export interface DatabaseRow {
    index: number;
    name: string;
}

export interface CandidateRow {
    index: number;
    title: string;
    username: string;
    dbName: string;
    groupPath: string;
    created: string;
}

export interface SiteValue {
    field: "site" | "account" | "displayName";
    value: string;
}

// Translation key of the heading for the request.
export function headingKeyFor(context: ContextMessage): string {
    if (context.op === Op.Get) return "passkey_consent_heading_get";
    return context.excluded ? "passkey_consent_heading_excluded" : "passkey_consent_heading_create";
}

export function databaseRows(context: ContextMessage): DatabaseRow[] {
    return (context.databases ?? []).map(d => ({ index: Number(d.index), name: sanitiseForDisplay(d.name) }));
}

export function candidateRows(context: ContextMessage): CandidateRow[] {
    return (context.candidates ?? []).map(c => ({
        index: Number(c.index),
        title: sanitiseForDisplay(c.title),
        username: sanitiseForDisplay(c.username),
        dbName: sanitiseForDisplay(c.dbName),
        groupPath: sanitiseForDisplay(c.groupPath),
        created: formatCreatedAt(typeof c.createdAt === "string" ? c.createdAt : "")
    }));
}

// The page-supplied names, in the order shown. Empty values are left out.
export function siteValues(context: ContextMessage): SiteValue[] {
    const values: SiteValue[] = [
        { field: "site", value: sanitiseForDisplay(context.rpNameDisplay) },
        { field: "account", value: sanitiseForDisplay(context.userNameDisplay) },
        { field: "displayName", value: sanitiseForDisplay(context.userDisplayNameDisplay) }
    ];
    return values.filter(v => v.value !== "");
}

// Shown when the RP ID is a parent of the origin's host (11.2).
export function showsParentDomainLine(context: ContextMessage): boolean {
    return isParentDomain(context.rpId, context.origin);
}
