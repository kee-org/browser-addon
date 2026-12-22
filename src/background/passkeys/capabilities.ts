// Caches what each passkey-capable session reports through GetPasskeyCapabilities (V2-C2). The cache
// is keyed by the session object (F-10), so it never mixes two sessions that report the same database
// name. It lives only in this service worker: it is never part of KeeState and never sent on a port.
// Nothing reads it yet (F8/F9 will). Pure: the transport and the session list are injected, so this
// module never imports the Kee singleton.

import { KeeLog } from "../../common/Logger";
import { getPasskeyCapabilitiesRpc, type RpcSend, type SessionLike } from "./passkeyRpc";

export interface PasskeyCapabilities {
    userVerification: string[];
    algorithms: number[];
}

const cache = new WeakMap<object, PasskeyCapabilities>();

// Refreshes the cache for every session in the list. A failed call deletes the session's entry, so
// the session reads as "not available". Never rejects: any error is caught and logged at debug level
// (method and outcome only, never the reply).
export async function refreshPasskeyCapabilities(send: RpcSend, sessions: () => SessionLike[]): Promise<void> {
    try {
        const list = sessions();
        await Promise.all(list.map(session => refreshOne(send, session)));
    } catch {
        KeeLog.debug("passkey capabilities refresh: could not list sessions");
    }
}

async function refreshOne(send: RpcSend, session: SessionLike): Promise<void> {
    try {
        const outcome = await getPasskeyCapabilitiesRpc(send, session);
        if ("code" in outcome) {
            cache.delete(session);
            KeeLog.debug(`passkey capabilities refresh: GetPasskeyCapabilities failed (${outcome.code}); not available`);
        } else {
            cache.set(session, outcome.value);
            KeeLog.debug("passkey capabilities refresh: GetPasskeyCapabilities ok");
        }
    } catch {
        cache.delete(session);
        KeeLog.debug("passkey capabilities refresh: GetPasskeyCapabilities threw; not available");
    }
}

// The latest capabilities for this session, or undefined when none are known.
export function capabilitiesFor(session: SessionLike): PasskeyCapabilities | undefined {
    if (!session || typeof session !== "object") return undefined;
    return cache.get(session);
}
