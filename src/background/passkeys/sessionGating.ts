// Which session managers may serve passkey RPCs (PASSKEYS_PLAN SI-26, 15.2, F-10). Pure apart from the
// compile-time define, which Vite replaces with a boolean. It is undefined under Vitest, so it reads false.

import { FeatureFlags } from "../../common/FeatureFlags";

// Marker for the e2e-only branch. The bundle guard (13.5) checks that this text is absent from prod and beta
// background bundles, which it is because the branch is removed when the define is false.
export function passkeyE2eMarker(name: string): boolean {
    return name.length > 0;
}

// True only in the bundle made by `npm run test:e2e:build` (VITE_KEE_E2E=1). Production and beta builds
// define it as false, so event sessions are never admitted there.
export function e2eEventSessionAdmitted(): boolean {
    if (typeof __KEE_E2E_PASSKEY_EVENT_SESSION__ !== "undefined" && __KEE_E2E_PASSKEY_EVENT_SESSION__) {
        return passkeyE2eMarker("E2E_PASSKEY_EVENT_SESSION_ENABLED");
    }
    return false;
}

// A session is admitted when it is the WebSocket session (or an event session in an e2e build) and it
// advertises the passkey feature and DTO v2 R2. Sessions are identified by their role, never by file name.
export function passkeySessionAdmitted(
    features: string[],
    isWebsocketSession: boolean,
    eventSessionsAllowed: boolean
): boolean {
    if (!isWebsocketSession && !eventSessionsAllowed) return false;
    return FeatureFlags.serverSupportsPasskeys(features);
}
