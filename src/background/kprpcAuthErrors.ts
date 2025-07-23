// KeePassRPC reports several unrelated problems with the single AUTH_FAILED code. The
// reason is only given as an English sentence in messageParams[0], so we recognise the
// sentences that KeePassRPC is known to send. Anything else (including older KeePassRPC
// versions that send no reason) is treated as the historic "probably a wrong password".

export type AuthFailureReason =
    // KeePassRPC is refusing new pairing attempts for a while after too many failures
    | "THROTTLED"
    // KeePassRPC has no record of the key that Kee stored after an earlier pairing
    | "STORED_KEY_NOT_FOUND"
    // KeePassRPC's record of the stored key belongs to a different username
    | "USERNAME_MISMATCH"
    // SRP proof or key challenge response did not match
    | "KEYS_MISMATCH"
    // Kee answered a key challenge that KeePassRPC had not issued on this connection
    | "CHALLENGE_NOT_STARTED"
    // Kee sent a JSON-RPC request before the connection was authorised
    | "NOT_AUTHORISED"
    | "UNKNOWN";

export interface AuthFailure {
    reason: AuthFailureReason;
    // Only for THROTTLED: how long KeePassRPC asked us to wait
    retryAfterSeconds?: number;
}

const THROTTLED = /^Too many unsuccessful pairing attempts\. Try again in (\d+) seconds?\.?$/;

export function classifyAuthFailure(messageParams: unknown): AuthFailure {
    const detail =
        Array.isArray(messageParams) && typeof messageParams[0] === "string"
            ? messageParams[0].trim()
            : "";

    const throttled = THROTTLED.exec(detail);
    if (throttled) {
        const seconds = parseInt(throttled[1], 10);
        return {
            reason: "THROTTLED",
            retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 1
        };
    }
    if (detail.startsWith("Stored key not found")) return { reason: "STORED_KEY_NOT_FOUND" };
    if (detail.startsWith("Username mismatch")) return { reason: "USERNAME_MISMATCH" };
    if (detail === "Keys do not match") return { reason: "KEYS_MISMATCH" };
    if (detail === "Key challenge not started") return { reason: "CHALLENGE_NOT_STARTED" };
    if (detail === "Not authorised") return { reason: "NOT_AUTHORISED" };
    return { reason: "UNKNOWN" };
}
