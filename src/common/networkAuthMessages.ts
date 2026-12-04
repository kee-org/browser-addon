// Messages between the network auth chooser window (src/dialogs/NetworkAuth.ts) and the background
// (src/background/networkAuthDialogs.ts), sent over a runtime port named NETWORK_AUTH_PORT_NAME.
// Pure: no browser APIs. Each parser accepts only the known kinds and members, returns a fresh plain
// object, never returns the input object and never throws.
//
// Credentials never travel to the dialog. It receives display rows (NetworkAuthEntryView) and answers
// with the index of a row; the background keeps the entries and their passwords. The only secret that
// travels the other way is a login the user types into the dialog's own form (kind "manual").

export const NETWORK_AUTH_PORT_NAME = "networkAuthDialog";

// The dialog tells the background it is still open this often. An open port also keeps a Chromium
// service worker alive while the user decides.
export const NETWORK_AUTH_ALIVE_INTERVAL_MS = 10000;

// The background ignores a decision that arrives sooner than this after it sent the first context to
// the window, so a click or key press meant for the page cannot land on a window that just opened.
// The dialog enforces its own, longer, visible-and-focused delay before it enables its buttons.
export const NETWORK_AUTH_MIN_DECISION_MS = 500;

// Size limits for anything a parser accepts.
export const NETWORK_AUTH_MAX_ENTRIES = 200;
export const NETWORK_AUTH_MAX_TEXT = 2048;
export const NETWORK_AUTH_MAX_ICON = 200000;
export const NETWORK_AUTH_MAX_SECRET = 4096;

// One matched entry, as the dialog shows it. Never contains a password or any field value other
// than the username.
export interface NetworkAuthEntryView {
    // Index into the background's sorted entry list for this dialog.
    index: number;
    title: string;
    // "" when the entry has no username value.
    username: string;
    dbName: string;
    groupPath: string;
    // Base64 PNG data, or "" when there is no icon.
    iconImageData: string;
}

// What the dialog is for:
// - "choose": pick one of `entries` (stage 1).
// - "locked": the database is locked; the dialog offers to unlock it (stage 2).
// - "manual": nothing matched; the dialog offers its own login form (stage 2).
export type NetworkAuthDialogMode = "choose" | "locked" | "manual";

export interface NetworkAuthContext {
    kind: "context";
    mode: NetworkAuthDialogMode;
    entries: NetworkAuthEntryView[];
    // host[:port] of the challenged URL, for display (Unicode, not punycode).
    host: string;
    // The challenged URL without its query or fragment, for display.
    url: string;
    // The realm the server or proxy sent. May be "".
    realm: string;
    isProxy: boolean;
    // host[:port] of the proxy that asks (from the challenger), or null when unknown or not a proxy.
    proxyHost: string | null;
    // True when the challenge is not for the top-level page the user opened (a sub-frame or a
    // sub-resource such as an image or script).
    embedded: boolean;
    // host[:port] of the page or document that made the request, when known and different from
    // `host`; otherwise null.
    pageHost: string | null;
    // True when Kee already answered this same request and the server asked again, so the
    // credentials Kee sent were not accepted.
    rejected: boolean;
    // How many browser requests this window will answer (parallel identical challenges are merged).
    requestCount: number;
    // Stage 2: name of the database a login typed into the dialog would be saved to, or null when
    // saving is not available.
    saveTarget: string | null;
    // Stage 2: true after the user asked Kee to unlock and before the database opened.
    unlocking: boolean;
}

export type NetworkAuthToDialog = NetworkAuthContext;

export type NetworkAuthFromDialog =
    | { kind: "hello"; token: string }
    | { kind: "alive" }
    // The user picked entries[index]. `trusted` is the triggering event's isTrusted flag.
    | { kind: "choose"; index: number; trusted: boolean }
    // The user wants the browser's own login prompt. Closes the window.
    | { kind: "browserPrompt" }
    // Stage 2: the user asked Kee to unlock the database.
    | { kind: "unlock"; trusted: boolean }
    // Stage 2: the user typed a login into the dialog's form. `save` asks Kee to save it once the
    // server has accepted it.
    | { kind: "manual"; username: string; password: string; save: boolean; trusted: boolean };

// The token in the window URL fragment: 16 random bytes as 22 base64url characters.
export const NETWORK_AUTH_TOKEN_FORMAT = /^[A-Za-z0-9_-]{22}$/;

// ---- helpers --------------------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

// True when `value` has exactly these own keys.
function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
    const own = Object.keys(value);
    return own.length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
}

function str(value: unknown, max: number): string | null {
    return typeof value === "string" && value.length <= max ? value : null;
}

function nullableStr(value: unknown, max: number): string | null | undefined {
    if (value === null) return null;
    const s = str(value, max);
    return s === null ? undefined : s;
}

function bool(value: unknown): boolean | null {
    return typeof value === "boolean" ? value : null;
}

function index(value: unknown, limit: number): number | null {
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) < limit ? (value as number) : null;
}

const ENTRY_KEYS = ["index", "title", "username", "dbName", "groupPath", "iconImageData"];

function parseEntryView(value: unknown): NetworkAuthEntryView | null {
    if (!isPlainObject(value) || !hasExactKeys(value, ENTRY_KEYS)) return null;
    const i = index(value.index, NETWORK_AUTH_MAX_ENTRIES);
    const title = str(value.title, NETWORK_AUTH_MAX_TEXT);
    const username = str(value.username, NETWORK_AUTH_MAX_TEXT);
    const dbName = str(value.dbName, NETWORK_AUTH_MAX_TEXT);
    const groupPath = str(value.groupPath, NETWORK_AUTH_MAX_TEXT);
    const iconImageData = str(value.iconImageData, NETWORK_AUTH_MAX_ICON);
    if (i === null || title === null || username === null || dbName === null || groupPath === null || iconImageData === null) {
        return null;
    }
    return { index: i, title, username, dbName, groupPath, iconImageData };
}

const CONTEXT_KEYS = [
    "kind",
    "mode",
    "entries",
    "host",
    "url",
    "realm",
    "isProxy",
    "proxyHost",
    "embedded",
    "pageHost",
    "rejected",
    "requestCount",
    "saveTarget",
    "unlocking"
];

// ---- parsers --------------------------------------------------------------------------------------

export function parseToDialog(value: unknown): NetworkAuthToDialog | null {
    if (!isPlainObject(value) || value.kind !== "context" || !hasExactKeys(value, CONTEXT_KEYS)) return null;
    const mode = value.mode;
    if (mode !== "choose" && mode !== "locked" && mode !== "manual") return null;
    if (!Array.isArray(value.entries) || value.entries.length > NETWORK_AUTH_MAX_ENTRIES) return null;
    const entries: NetworkAuthEntryView[] = [];
    for (const raw of value.entries) {
        const entry = parseEntryView(raw);
        if (!entry) return null;
        entries.push(entry);
    }
    const host = str(value.host, NETWORK_AUTH_MAX_TEXT);
    const url = str(value.url, NETWORK_AUTH_MAX_TEXT);
    const realm = str(value.realm, NETWORK_AUTH_MAX_TEXT);
    const isProxy = bool(value.isProxy);
    const proxyHost = nullableStr(value.proxyHost, NETWORK_AUTH_MAX_TEXT);
    const embedded = bool(value.embedded);
    const pageHost = nullableStr(value.pageHost, NETWORK_AUTH_MAX_TEXT);
    const rejected = bool(value.rejected);
    const requestCount = index(value.requestCount, 10000);
    const saveTarget = nullableStr(value.saveTarget, NETWORK_AUTH_MAX_TEXT);
    const unlocking = bool(value.unlocking);
    if (
        host === null ||
        url === null ||
        realm === null ||
        isProxy === null ||
        proxyHost === undefined ||
        embedded === null ||
        pageHost === undefined ||
        rejected === null ||
        requestCount === null ||
        saveTarget === undefined ||
        unlocking === null
    ) {
        return null;
    }
    return {
        kind: "context",
        mode,
        entries,
        host,
        url,
        realm,
        isProxy,
        proxyHost,
        embedded,
        pageHost,
        rejected,
        requestCount,
        saveTarget,
        unlocking
    };
}

export function parseFromDialog(value: unknown): NetworkAuthFromDialog | null {
    if (!isPlainObject(value)) return null;
    switch (value.kind) {
        case "hello": {
            if (!hasExactKeys(value, ["kind", "token"])) return null;
            const token = str(value.token, 64);
            return token !== null && NETWORK_AUTH_TOKEN_FORMAT.test(token) ? { kind: "hello", token } : null;
        }
        case "alive":
            return hasExactKeys(value, ["kind"]) ? { kind: "alive" } : null;
        case "browserPrompt":
            return hasExactKeys(value, ["kind"]) ? { kind: "browserPrompt" } : null;
        case "choose": {
            if (!hasExactKeys(value, ["kind", "index", "trusted"])) return null;
            const i = index(value.index, NETWORK_AUTH_MAX_ENTRIES);
            const trusted = bool(value.trusted);
            return i === null || trusted === null ? null : { kind: "choose", index: i, trusted };
        }
        case "unlock": {
            if (!hasExactKeys(value, ["kind", "trusted"])) return null;
            const trusted = bool(value.trusted);
            return trusted === null ? null : { kind: "unlock", trusted };
        }
        case "manual": {
            if (!hasExactKeys(value, ["kind", "username", "password", "save", "trusted"])) return null;
            const username = str(value.username, NETWORK_AUTH_MAX_SECRET);
            const password = str(value.password, NETWORK_AUTH_MAX_SECRET);
            const save = bool(value.save);
            const trusted = bool(value.trusted);
            if (username === null || password === null || save === null || trusted === null) return null;
            return { kind: "manual", username, password, save, trusted };
        }
        default:
            return null;
    }
}
