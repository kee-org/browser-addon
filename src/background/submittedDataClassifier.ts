import type { SubmittedData, UpdateTarget } from "../common/SubmittedData";
import { Entry } from "../common/model/Entry";
import {
    classifySubmittedLogin,
    normalizeUsername,
    SubmittedLoginClassification,
    usernameOf
} from "../common/submittedLogin";
import { sameSite } from "../common/sameSite";
import { KeeLog } from "../common/Logger";

// How long to wait for KeePassRPC to answer a lookup before offering the save anyway.
export const FIND_LOGINS_TIMEOUT_MS = 2000;

export interface ClassifySubmissionOptions {
    submitted: SubmittedData;
    // False when no database is open. Every KeePassRPC call on a locked database shows the unlock
    // dialog, so no lookup is made in that case.
    databaseIsOpen: boolean;
    findLogins: (url: string) => Promise<Entry[] | undefined>;
    timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Decides whether a submitted login is already in the database. Every failure path fails open
// and returns "new", so the user is offered the save as before.
export async function classifySubmission({
    submitted,
    databaseIsOpen,
    findLogins,
    timeoutMs = FIND_LOGINS_TIMEOUT_MS
}: ClassifySubmissionOptions): Promise<SubmittedLoginClassification> {
    // Masked passwords are ignored even when no lookup can be made.
    const masked = classifySubmittedLogin(submitted, []);
    if (masked.kind === "ignore") return masked;

    if (!databaseIsOpen) return { kind: "new" };

    let found: Entry[] | undefined;
    try {
        found = await withTimeout(findLogins(submitted.url), timeoutMs);
    } catch (e) {
        KeeLog.debug("Could not look up existing logins for a submitted form; offering to save");
        return { kind: "new" };
    }
    if (!found) {
        KeeLog.debug("No lookup result for a submitted form; offering to save");
        return { kind: "new" };
    }

    // Entries without a password are skipped by classifySubmittedLogin.
    return classifySubmittedLogin(submitted, found);
}

// Copies only what the popup needs to find the entry again: its identifiers and a label. No
// password data is copied.
export function updateTargetOf(entry: Entry): UpdateTarget {
    return {
        uuid: entry.uuid,
        dbFileName: entry.database?.fileName ?? "",
        label: Entry.getUsernameField(entry)?.value || entry.title || ""
    };
}

// A later login on the same site with the same username supersedes an earlier pending offer.
// If either side has no username, the site alone decides.
export function shouldWithdrawPending(
    pending: SubmittedData,
    filled: { url: string; username?: string }
): boolean {
    if (!sameSite(pending.url, filled.url)) return false;
    const pendingUsername = normalizeUsername(usernameOf(pending.fields));
    const filledUsername = normalizeUsername(filled.username);
    if (!pendingUsername || !filledUsername) return true;
    return pendingUsername === filledUsername;
}
