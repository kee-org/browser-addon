// Which session managers may serve passkey RPCs (PASSKEYS_PLAN C1, SI-26, 15.2, F-10). Pure: no `kee` import,
// so the rule can be unit-tested. The caller passes the session's role and the Kee Vault port's sender URL.

import { FeatureFlags } from "../../common/FeatureFlags";
import { KEE_VAULT_ORIGINS } from "../../common/vaultUrls";

// "websocket" is KeePassRPC or the Kee Vault 2 desktop app. "event" is the Kee Vault web page session.
export type PasskeySessionRole = "websocket" | "event";

// True when the URL parses and its origin (scheme, host and port) is exactly one of the Kee Vault origins.
export function isKeeVaultOrigin(url: string | undefined): boolean {
    if (!url) return false;
    try {
        return KEE_VAULT_ORIGINS.includes(new URL(url).origin);
    } catch {
        return false;
    }
}

// A session is admitted when it advertises the passkey feature and DTO v2 R2, and either it is the WebSocket
// session, or it is an event session whose Kee Vault port was opened from a Kee Vault origin. Sessions are
// identified by their role, never by file name.
export function passkeySessionAdmitted(
    features: string[],
    role: PasskeySessionRole,
    vaultPortUrl: string | undefined
): boolean {
    if (!FeatureFlags.serverSupportsPasskeys(features)) return false;
    if (role === "websocket") return true;
    return isKeeVaultOrigin(vaultPortUrl);
}
