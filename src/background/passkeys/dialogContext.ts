// Builds the `context` message for the consent window (PASSKEYS_PLAN 6.7, 11.2, F-19). Pure.
// Every page or server string is sanitised here as well as in the dialog: bidi controls and control
// characters are removed, and the result is truncated (display limit of 64 characters, 11.2).

import type { PasskeyRequest, CandidateInfo, DatabaseInfo } from "./PasskeyRequest";
import { DialogKind, Op } from "../../passkeys/messages";
import type { BackgroundToDialog } from "../../passkeys/messages";

const DISPLAY_LIMIT = 64;

// Code point ranges that must never reach the dialog: C0 and C1 controls, ALM, LRM/RLM, and the bidi
// embedding, override and isolate controls (F-19, 11.2).
const UNSAFE_RANGES: ReadonlyArray<readonly [number, number]> = [
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0x061c, 0x061c],
    [0x200e, 0x200f],
    [0x202a, 0x202e],
    [0x2066, 0x2069]
];

function isUnsafe(codePoint: number): boolean {
    return UNSAFE_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}

export function sanitiseDisplay(text: unknown): string {
    if (typeof text !== "string") return "";
    const kept = Array.from(text).filter(ch => !isUnsafe(ch.codePointAt(0)));
    return kept.slice(0, DISPLAY_LIMIT).join("");
}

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

function databaseView(d: DatabaseInfo) {
    return { index: d.index, name: sanitiseDisplay(d.name) };
}

// The context for one request. The dialog gets only what it needs: no UUIDs, credential ids or paths.
export function dialogContextFor(req: PasskeyRequest): BackgroundToDialog {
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
        return { ...common, databases: req.databases.map(databaseView), existingEntries: [] };
    }
    return { ...common, candidates: req.candidates.map(candidateView) };
}
