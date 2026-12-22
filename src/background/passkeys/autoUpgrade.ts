// Automatic passkey upgrades (F4, PASSKEYS_V2 4.4). Pure: the rules, the attempt record and the notice record. The
// manager does the I/O (lookups, the claim, the RPC, storage, the notification); nothing here touches a browser API.

export const UPGRADE_WINDOW_MS = 5 * 60 * 1000;
export const ATTEMPT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const NOTICE_TTL_MS = 10 * 60 * 1000;
// The lookups of an upgrade share this budget. The bridge gives a claimed call no deadline, but an unclaimed one
// falls through after 2.8 s, so the lookups must finish well before that.
export const UPGRADE_LOOKUP_MS = 2000;

export const UPGRADE_ATTEMPTS_KEY = "passkeyUpgradeAttempts";
export const UPGRADE_NOTICE_KEY = "passkeyUpgradeNotice";

const TITLE_MAX_CHARS = 100;

// What the popup is told about the last upgrade: no secrets, and the credential id only so Undo can name it.
export interface UpgradeNotice {
    rpId: string;
    title: string;
    entryUuid: string;
    dbFileName: string;
    credentialId: string;
}

// The username rule (F4): the page's user name is the entry's username, ignoring case. A page that gives no user name
// is accepted only for the entry Kee filled (the sign-in flow's entry).
export function usernameRuleHolds(entryUsername: string, userName: string, isFilledEntry: boolean): boolean {
    const wanted = userName.trim().toLowerCase();
    if (wanted === "") return isFilledEntry;
    return wanted === entryUsername.trim().toLowerCase();
}

export function attemptKey(entryUuid: string, rpId: string): string {
    return `${entryUuid}|${rpId}`;
}

// Reads the stored attempt map. Anything that is not a map of numbers is an empty map.
export function readAttempts(value: unknown): Record<string, number> {
    const out: Record<string, number> = {};
    if (!value || typeof value !== "object") return out;
    for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
        if (typeof at === "number" && Number.isFinite(at)) out[key] = at;
    }
    return out;
}

// True when an attempt for this key is recorded within the last 24 hours.
export function attemptRecorded(attempts: Record<string, number>, key: string, now: number): boolean {
    const at = attempts[key];
    return typeof at === "number" && now - at < ATTEMPT_WINDOW_MS;
}

// The attempt map with this attempt added and every attempt older than the window dropped.
export function withAttempt(attempts: Record<string, number>, key: string, now: number): Record<string, number> {
    const kept: Record<string, number> = {};
    for (const [k, at] of Object.entries(attempts)) {
        if (now - at < ATTEMPT_WINDOW_MS) kept[k] = at;
    }
    kept[key] = now;
    return kept;
}

// Control characters and runs of white space are replaced by one space, and the title is capped. Entry titles come
// from the database, and this text is shown in a notification and in the popup.
export function sanitizeTitle(title: string): string {
    // eslint-disable-next-line no-control-regex
    const plain = title.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return plain.length > TITLE_MAX_CHARS ? plain.slice(0, TITLE_MAX_CHARS) : plain;
}

// A stored notice is used only if it has the expected shape and is recent.
export function noticeFresh(value: unknown, now: number): value is UpgradeNotice & { at: number } {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return (
        typeof v.rpId === "string" &&
        typeof v.title === "string" &&
        typeof v.entryUuid === "string" &&
        typeof v.dbFileName === "string" &&
        typeof v.credentialId === "string" &&
        typeof v.at === "number" &&
        now - v.at <= NOTICE_TTL_MS
    );
}
