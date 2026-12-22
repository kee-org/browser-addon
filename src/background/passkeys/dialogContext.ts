// Builds the `context` message for the consent window (PASSKEYS_PLAN 6.7, 11.2, F-19). Pure.
// Every page or server string is sanitised here as well as in the dialog: bidi controls and control
// characters are removed, and the result is truncated (display limit of 64 characters, 11.2).

import type { PasskeyRequest, CandidateInfo } from "./PasskeyRequest";
import { DialogKind, Op } from "../../passkeys/messages";
import type { BackgroundToDialog } from "../../passkeys/messages";
import { GROUP_LIST_MAX } from "../../passkeys/constants";
import { sanitiseForDisplay as sanitiseDisplay } from "../../common/displaySanitise";
import { defaultExistingIndexOf, type ExistingItem } from "./existingCandidates";

// True when any DNS label of the RP ID is an IDN (punycode) label, so the dialog can warn (F-19).
export function hasIdnLabel(rpId: string): boolean {
    return rpId.split(".").some(label => label.startsWith("xn--"));
}

function candidateView(c: CandidateInfo) {
    return {
        index: c.index,
        username: sanitiseDisplay(c.username),
        title: sanitiseDisplay(c.title),
        dbName: sanitiseDisplay(c.dbName),
        groupPath: sanitiseDisplay(c.groupPath),
        createdAt: typeof c.createdAt === "string" ? c.createdAt.slice(0, 40) : ""
    };
}

// ---- create: the "Save to" choices (F2) -----------------------------------------------------------

// The group list of the consent window is capped by count and by characters, so the context message
// stays under MESSAGE_MAX_CHARS (messages.ts). Each entry costs its path length plus a fixed overhead.
export const GROUP_CHARS_BUDGET = 16000;
const GROUP_ENTRY_OVERHEAD = 48;

// What the background knows about one creatable database: its name and its groups (root first).
export interface CreateDatabaseInput {
    dbFileName: string;
    name: string;
    groups: { uuid: string; path: string }[];
}

export interface CreateViewInput {
    databases: CreateDatabaseInput[];
    // Ranked and filtered candidates; `dbIndex` is the position in `databases`.
    existing: (ExistingItem & { title: string; dbIndex: number; entryUuid: string })[];
    userName: string;
    mruGroupFor(dbFileName: string): string | undefined;
}

// The create context, split into what the dialog may see and what only the background may use.
export interface CreateView {
    databases: { index: number; name: string; defaultGroupIndex: number }[];
    groups: { index: number; dbIndex: number; path: string }[];
    existingEntries: { index: number; title: string; username: string; dbIndex: number }[];
    defaultExistingIndex: number;
    // Background only (SI-3): what each index stands for. Never sent to the consent window.
    groupTargets: { uuid: string; dbIndex: number }[];
    // The parent group for a new entry in each database when the user does not choose one (null: root).
    defaultParentUuid: (string | null)[];
    existingTargets: { entryUuid: string; dbIndex: number }[];
}

// Keeps the groups of every database within the count and character limits, in database order.
function keptGroups(databases: CreateDatabaseInput[]): { uuid: string; path: string; dbIndex: number }[][] {
    let budget = GROUP_CHARS_BUDGET;
    let count = 0;
    return databases.map((db, dbIndex) => {
        const kept: { uuid: string; path: string; dbIndex: number }[] = [];
        for (const group of db.groups) {
            const path = sanitiseDisplay(group.path);
            const cost = path.length + GROUP_ENTRY_OVERHEAD;
            if (count >= GROUP_LIST_MAX || cost > budget) break;
            budget -= cost;
            count++;
            kept.push({ uuid: group.uuid, path, dbIndex });
        }
        return kept;
    });
}

export function buildCreateView(input: CreateViewInput): CreateView {
    const kept = keptGroups(input.databases);
    const groups: CreateView["groups"] = [];
    const groupTargets: CreateView["groupTargets"] = [];
    const databases: CreateView["databases"] = [];
    const defaultParentUuid: (string | null)[] = [];
    kept.forEach((list, dbIndex) => {
        const offset = groups.length;
        for (const g of list) {
            groups.push({ index: groups.length, dbIndex, path: g.path });
            groupTargets.push({ uuid: g.uuid, dbIndex });
        }
        const mru = input.mruGroupFor(input.databases[dbIndex].dbFileName);
        const mruLocal = mru === undefined ? -1 : list.findIndex(g => g.uuid === mru);
        // The MRU group when it is still listed, else the root group (the first one), else none.
        const localDefault = mruLocal >= 0 ? mruLocal : list.length > 0 ? 0 : -1;
        databases.push({
            index: dbIndex,
            name: sanitiseDisplay(input.databases[dbIndex].name),
            defaultGroupIndex: localDefault >= 0 ? offset + localDefault : -1
        });
        // Without a listed MRU group the server gets null, which is the root group.
        defaultParentUuid.push(mruLocal >= 0 ? list[mruLocal].uuid : null);
    });
    const existingEntries = input.existing.map((e, index) => ({
        index,
        title: sanitiseDisplay(e.title),
        username: sanitiseDisplay(e.username),
        dbIndex: e.dbIndex
    }));
    return {
        databases,
        groups,
        existingEntries,
        defaultExistingIndex: defaultExistingIndexOf(
            input.existing.map(e => e.username),
            input.userName
        ),
        groupTargets,
        defaultParentUuid,
        existingTargets: input.existing.map(e => ({ entryUuid: e.entryUuid, dbIndex: e.dbIndex }))
    };
}

// The context for one request. The dialog gets only what it needs: no UUIDs, file names, credential ids
// or paths. Create requests pass their CreateView, which holds the dialog-facing lists.
export function dialogContextFor(req: PasskeyRequest, create?: CreateView): BackgroundToDialog {
    const common = {
        kind: DialogKind.Context as const,
        op: req.op,
        origin: req.origin,
        rpId: req.rpId,
        idn: hasIdnLabel(req.rpId),
        rpNameDisplay: sanitiseDisplay(req.createUser?.rpName ?? ""),
        userNameDisplay: sanitiseDisplay(req.createUser?.userName ?? ""),
        userDisplayNameDisplay: sanitiseDisplay(req.createUser?.userDisplayName ?? ""),
        timeoutMs: req.userTimeoutMs,
        uv: req.uv,
        excluded: req.excludedHit
    };
    if (req.op === Op.Create) {
        const view = create ?? { databases: [], groups: [], existingEntries: [], defaultExistingIndex: -1 };
        return {
            ...common,
            databases: view.databases,
            groups: view.groups,
            existingEntries: view.existingEntries,
            defaultExistingIndex: view.defaultExistingIndex
        };
    }
    // Conditional (F3): only the booleans, never entry data. Modal get contexts keep their shape.
    if (req.conditional) {
        return { ...common, candidates: req.candidates.map(candidateView), conditional: true, passwordsAvailable: req.passwordsAvailable };
    }
    return { ...common, candidates: req.candidates.map(candidateView) };
}
