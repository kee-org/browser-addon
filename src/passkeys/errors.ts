// Typed error vocabularies for the passkey modules. Pure: no imports, no side effects.
// Every value is a string so it can cross postMessage and JSON boundaries unchanged.

// DOMException names the MAIN script may reject with (see 9.2 and 6.3). The page only ever sees
// these fixed names with fixed messages, never text written by Kee.
export const enum RejectCode {
    NotAllowed = "NotAllowedError",
    InvalidState = "InvalidStateError",
    Abort = "AbortError",
    Security = "SecurityError"
}

const REJECT_CODES: readonly string[] = ["NotAllowedError", "InvalidStateError", "AbortError", "SecurityError"];

export function isRejectCode(value: unknown): value is RejectCode {
    return typeof value === "string" && REJECT_CODES.includes(value);
}

// Why an RP ID or origin was refused. Every reason means "fall through to the browser" (8.2).
export const enum FallthroughReason {
    BadInput = "bad-input",
    Insecure = "insecure",
    Userinfo = "userinfo",
    IpHost = "ip-host",
    Length = "length",
    Syntax = "syntax",
    NotASuffix = "not-a-suffix",
    SingleLabel = "single-label",
    PublicSuffix = "public-suffix",
    NoRegistrableDomain = "no-registrable-domain"
}

// Stable codes returned by the KeePassRPC server (14.2). The server puts one at the start of the
// JSON-RPC error message; the extension maps it through passkeyErrorCodeOf.
export const enum PasskeyErrorCode {
    FeatureMissing = "PASSKEY_FEATURE_MISSING",
    Disabled = "PASSKEY_DISABLED",
    InvalidArgument = "PASSKEY_INVALID_ARGUMENT",
    RpIdInvalid = "PASSKEY_RPID_INVALID",
    ClientDataMismatch = "PASSKEY_CLIENTDATA_MISMATCH",
    Excluded = "PASSKEY_EXCLUDED",
    NotFound = "PASSKEY_NOT_FOUND",
    UvUnavailable = "PASSKEY_UV_UNAVAILABLE",
    KeyFormat = "PASSKEY_KEY_FORMAT",
    DbNotWritable = "PASSKEY_DB_NOT_WRITABLE",
    StorageFailed = "PASSKEY_STORAGE_FAILED",
    Replay = "PASSKEY_REPLAY",
    DbLocked = "PASSKEY_DB_LOCKED",
    Internal = "PASSKEY_INTERNAL",
    // Extension-local: the extension's own check of a server reply failed. It is never accepted from a
    // server (it is not in PASSKEY_ERROR_CODES), so a server sending this text maps to Internal.
    SignatureInvalid = "PASSKEY_SIGNATURE_INVALID"
}

const PASSKEY_ERROR_CODES: readonly string[] = [
    "PASSKEY_FEATURE_MISSING",
    "PASSKEY_DISABLED",
    "PASSKEY_INVALID_ARGUMENT",
    "PASSKEY_RPID_INVALID",
    "PASSKEY_CLIENTDATA_MISMATCH",
    "PASSKEY_EXCLUDED",
    "PASSKEY_NOT_FOUND",
    "PASSKEY_UV_UNAVAILABLE",
    "PASSKEY_KEY_FORMAT",
    "PASSKEY_DB_NOT_WRITABLE",
    "PASSKEY_STORAGE_FAILED",
    "PASSKEY_REPLAY",
    "PASSKEY_DB_LOCKED",
    "PASSKEY_INTERNAL"
];

const CODE_PREFIX = /^PASSKEY_[A-Z_]{1,40}/;

// Returns the PASSKEY_* code at the start of a server error message, or null for anything else.
// Total: any input type is accepted, and only a bounded prefix of the message is examined.
export function passkeyErrorCodeOf(message: unknown): PasskeyErrorCode | null {
    if (typeof message !== "string") return null;
    const match = CODE_PREFIX.exec(message.slice(0, 64));
    if (!match) return null;
    const code = match[0];
    const boundary = message.charAt(code.length);
    if (boundary !== "" && boundary !== ":" && boundary !== " ") return null;
    return PASSKEY_ERROR_CODES.includes(code) ? (code as PasskeyErrorCode) : null;
}
