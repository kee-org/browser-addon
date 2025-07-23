// Wires PasskeyManager to the real browser APIs, KeePassRPC and configuration. The only module in
// src/background/passkeys that imports the Kee singleton. The manager is created on first use, so
// importing this module has no side effects (the Kee module graph is circular).

import { KeeLog } from "../../common/Logger";
import { configManager } from "../../common/ConfigManager";
import { utils } from "../../common/utils";
import { kee } from "../KF";
import { PasskeyManager } from "./PasskeyManager";
import type { ScriptingApi } from "./registerContentScripts";

let manager: PasskeyManager | null = null;

// chrome.scripting's typings are wider than the subset used here (every field we pass is one it accepts).
export function passkeyScripting(): ScriptingApi {
    return chrome.scripting as unknown as ScriptingApi;
}

// SHA-256 of a copy of the bytes (WebCrypto's typings want an ArrayBuffer-backed view).
async function sha256(data: Uint8Array): Promise<Uint8Array> {
    const copy = new Uint8Array(data.length);
    copy.set(data);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
}

// Returns the single manager for this service worker.
export function getPasskeyManager(): PasskeyManager {
    if (!manager) manager = new PasskeyManager(buildEnv());
    return manager;
}

function buildEnv() {
    return {
        runtimeId: chrome.runtime.id,
        dialogUrl: chrome.runtime.getURL("dist/dialogs/passkeyConsent.html"),
        now: () => Date.now(),
        random: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
        digest: sha256,
        schedule: (ms: number, run: () => void) => {
            const handle = setTimeout(run, ms);
            return () => clearTimeout(handle);
        },
        psl: {
            getPublicSuffix: (host: string) => utils.psl.getPublicSuffix(host),
            getDomain: (host: string) => utils.psl.getDomain(host)
        },
        windows: chrome.windows,
        tabs: chrome.tabs,
        storage: {
            get: (key: string) => chrome.storage.session.get(key),
            set: (items: Record<string, unknown>) => chrome.storage.session.set(items)
        },
        sessions: () => kee.KeePassRPC.passkeySessions(),
        rpcSend: (session: object, method: string, params: unknown[]) =>
            kee.KeePassRPC.sendPasskeyRpc(session as never, method, params),
        appReady: () => kee.store.state.connected && kee.store.state.KeePassDatabases.length > 0,
        settings: () => ({
            enabled: configManager.current.passkeysEnabled === true,
            mruGroup: configManager.current.mruGroup ?? {},
            siteDisabled: (origin: string) => configManager.siteConfigFor(origin)?.passkeysDisabled === true
        }),
        notifyPossibleSave: (rpId: string) => {
            chrome.notifications.create({
                type: "basic",
                iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                title: $STR("passkey_notify_possible_save_title"),
                message: $STRF("passkey_notify_possible_save_message", [rpId])
            });
        },
        log: (level: "debug" | "warn", message: string) => {
            if (level === "warn") KeeLog.warn(message);
            else KeeLog.debug(message);
        }
    };
}
