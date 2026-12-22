// Turns the background's context into the rows the consent window shows (PASSKEYS_PLAN 11.2, 6.7,
// F-19). Pure. Every string from the page or the server is sanitised here as well as in the
// background, and no UUID, credential id or file path is copied into any row (SI-9).

import { formatCreatedAt, isParentDomain } from "./passkeyConsentState";
import { sanitiseForDisplay } from "../common/displaySanitise";
import type { ContextMessage } from "./passkeyConsentSession";
import { Op } from "../passkeys/messages";
import { PasskeyErrorCode } from "../passkeys/errors";

export interface DatabaseRow {
    index: number;
    name: string;
    defaultGroupIndex: number;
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

// Translation key of the message for the error phase. Only the signature refusal has its own text;
// every other code (and no code) shows the generic message.
export function errorMessageKeyFor(errorCode: string | null): string {
    return errorCode === PasskeyErrorCode.SignatureInvalid ? "passkey_consent_error_signature" : "passkey_consent_error";
}

// Translation key of the heading for the request.
export function headingKeyFor(context: ContextMessage): string {
    if (context.op === Op.Get) return "passkey_consent_heading_get";
    return context.excluded ? "passkey_consent_heading_excluded" : "passkey_consent_heading_create";
}

// Only the index, the name and the default group index are kept (no file name or uuid, SI-9).
export function databaseRows(context: Partial<ContextMessage>): DatabaseRow[] {
    return (context.databases ?? []).map(d => ({
        index: Number(d.index),
        name: sanitiseForDisplay(d.name),
        defaultGroupIndex: Number(d.defaultGroupIndex ?? -1)
    }));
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

// ---- create: the "Save to" section (F2) ------------------------------------------------------------
// Pure. The dialog sends only indices into the lists the background supplied (SI-3), so the selection
// rules live here, where they are unit tested. `groupIndex` is a flat index into `groups` (the same
// numbering the background uses), and `existingIndex` is an index into `existing`.

export interface SaveGroupRow {
    index: number;
    dbIndex: number;
    path: string;
}

export interface SaveExistingRow {
    index: number;
    title: string;
    username: string;
    dbIndex: number;
}

export interface SaveSource {
    databases: DatabaseRow[];
    groups: SaveGroupRow[];
    existing: SaveExistingRow[];
    defaultExistingIndex: number;
}

export type SaveMode = "new" | "existing";

// The user's current "Save to" choice. dbIndex is null only when there are no databases; groupIndex is
// null when the chosen database has no groups; existingIndex is the candidate highlighted in the list.
export interface SaveTo {
    mode: SaveMode;
    dbIndex: number | null;
    groupIndex: number | null;
    existingIndex: number | null;
}

// The wire message the dialog sends on approve for create (never a uuid, see messages.ts SELECTION_SPEC).
export type SavePayload = { mode: "new"; dbIndex: number; groupIndex?: number } | { mode: "existing"; existingIndex: number };

// Absent lists count as empty, so a partial context is accepted.
export function saveSourceOf(context: Partial<ContextMessage>): SaveSource {
    return {
        databases: databaseRows(context),
        groups: (context.groups ?? []).map(g => ({ index: Number(g.index), dbIndex: Number(g.dbIndex), path: sanitiseForDisplay(g.path) })),
        existing: (context.existingEntries ?? []).map(e => ({
            index: Number(e.index),
            title: sanitiseForDisplay(e.title),
            username: sanitiseForDisplay(e.username),
            dbIndex: Number(e.dbIndex)
        })),
        defaultExistingIndex: Number(context.defaultExistingIndex ?? -1)
    };
}

// The groups of one database, in the order the background listed them.
export function groupsOfDatabase(source: SaveSource, dbIndex: number | null): SaveGroupRow[] {
    return source.groups.filter(g => g.dbIndex === dbIndex);
}

// The default group of a database: the background's default, else its first group, else none.
function defaultGroupOf(source: SaveSource, dbIndex: number | null): number | null {
    const db = source.databases.find(d => d.index === dbIndex);
    if (db && db.defaultGroupIndex >= 0 && groupsOfDatabase(source, dbIndex).some(g => g.index === db.defaultGroupIndex)) {
        return db.defaultGroupIndex;
    }
    const first = groupsOfDatabase(source, dbIndex)[0];
    return first ? first.index : null;
}

// New entry is the default, unless the background found exactly one matching existing entry. The
// first database and its default group are chosen. An existing entry is highlighted if one is listed.
export function initialSaveTo(source: SaveSource): SaveTo {
    const dbIndex = source.databases.length > 0 ? source.databases[0].index : null;
    const hasDefaultExisting = source.defaultExistingIndex >= 0 && source.existing.some(e => e.index === source.defaultExistingIndex);
    const existingIndex = hasDefaultExisting ? source.defaultExistingIndex : source.existing.length > 0 ? source.existing[0].index : null;
    return {
        mode: hasDefaultExisting ? "existing" : "new",
        dbIndex,
        groupIndex: defaultGroupOf(source, dbIndex),
        existingIndex
    };
}

// Changing the database resets the group to that database's default (F2 design).
export function selectDatabase(source: SaveSource, state: SaveTo, dbIndex: number): SaveTo | null {
    if (!source.databases.some(d => d.index === dbIndex)) return null;
    return { ...state, mode: "new", dbIndex, groupIndex: defaultGroupOf(source, dbIndex) };
}

export function selectGroup(source: SaveSource, state: SaveTo, groupIndex: number): SaveTo | null {
    if (!groupsOfDatabase(source, state.dbIndex).some(g => g.index === groupIndex)) return null;
    return { ...state, mode: "new", groupIndex };
}

export function selectExisting(source: SaveSource, state: SaveTo, existingIndex: number): SaveTo | null {
    if (!source.existing.some(e => e.index === existingIndex)) return null;
    return { ...state, mode: "existing", existingIndex };
}

export function selectMode(source: SaveSource, state: SaveTo, mode: SaveMode): SaveTo | null {
    if (mode === "existing") return source.existing.length > 0 ? { ...state, mode } : null;
    return { ...state, mode };
}

// The payload for an approve, or null when the choice is not complete. A group is required when the
// database has groups; it is omitted when the database has none.
export function savePayloadFor(source: SaveSource, state: SaveTo): SavePayload | null {
    if (state.mode === "existing") {
        if (state.existingIndex === null || !source.existing.some(e => e.index === state.existingIndex)) return null;
        return { mode: "existing", existingIndex: state.existingIndex };
    }
    if (state.dbIndex === null || !source.databases.some(d => d.index === state.dbIndex)) return null;
    const groups = groupsOfDatabase(source, state.dbIndex);
    if (groups.length === 0) return { mode: "new", dbIndex: state.dbIndex };
    if (state.groupIndex === null || !groups.some(g => g.index === state.groupIndex)) return null;
    return { mode: "new", dbIndex: state.dbIndex, groupIndex: state.groupIndex };
}
