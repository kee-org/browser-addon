// Wires PasskeyManager to the real browser APIs, KeePassRPC and configuration. The only module in
// src/background/passkeys that imports the Kee singleton. The manager is created on first use, so
// importing this module has no side effects (the Kee module graph is circular).

import { KeeLog } from "../../common/Logger";
import { configManager } from "../../common/ConfigManager";
import { utils } from "../../common/utils";
import { Entry } from "../../common/model/Entry";
import type { Group } from "../../common/model/Group";
import { GROUP_LIST_MAX } from "../../passkeys/constants";
import { kee } from "../KF";
import { EventSessionManager } from "../EventSession";
import { WebsocketSessionManager } from "../WebsocketSession";
import { SessionType } from "../../common/SessionType";
import { rememberMruGroup } from "../mruGroup";
import { signInFlow } from "../signInFlow";
import { base64urlEncode } from "../../passkeys/base64url";
import { removePasskey, type RemovePasskeyCommand, type RemovePasskeyResult } from "./removePasskey";
import { UPGRADE_WINDOW_MS } from "./autoUpgrade";
import { PasskeyManager, type ExistingSource } from "./PasskeyManager";
import { verifyEs256WithWebCrypto } from "./webCryptoVerifier";
import type { ScriptingApi } from "./registerContentScripts";

let manager: PasskeyManager | null = null;

// The consent page inside the extension. The toolbar popup URL is relative to the extension root.
const CONSENT_PAGE_PATH = "dist/dialogs/passkeyConsent.html";

// The popup the manifest sets for every tab, as a path relative to the extension root (setPopup takes that form).
function defaultPopupPath(): string {
    const popup = chrome.runtime.getManifest().action?.default_popup ?? "dist/popup/index.html";
    return popup.replace(/^\.\//, "");
}

// The one database with this file name, or undefined when there are none or several (F2: ambiguous
// databases are never used for the passkey choices).
function uniqueDatabase(dbFileName: string) {
    const matches = kee.store.state.KeePassDatabases.filter(d => d.fileName === dbFileName);
    return matches.length === 1 ? matches[0] : undefined;
}

// The passkey-capable session that serves this database, or undefined. A database is served by the session of
// its own type (WebSocket or event), and only a session admitted for passkeys is returned (F-10). Each type has
// at most one session, so the match is unambiguous.
function passkeySessionForDatabase(dbFileName: string) {
    const db = uniqueDatabase(dbFileName);
    if (!db) return undefined;
    const wanted = db.sessionType === SessionType.Event ? EventSessionManager : WebsocketSessionManager;
    const matches = kee.KeePassRPC.passkeySessions().filter(s => s instanceof wanted);
    return matches.length === 1 ? matches[0] : undefined;
}

// Removes a passkey for the toolbar popup (F5). The session is the one that serves the entry's database, so the
// request goes only to an admitted passkey session (F-10). A successful removal refreshes the database lists.
export function removePasskeyForPopup(command: RemovePasskeyCommand | unknown): Promise<RemovePasskeyResult> {
    return removePasskey(
        {
            sessionFor: passkeySessionForDatabase,
            send: (session, method, params) => kee.KeePassRPC.sendPasskeyRpc(session as never, method, params),
            random: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
            encode: base64urlEncode,
            refresh: () => kee._refreshKPDB()
        },
        command
    );
}

// Groups of a database, root first, as "Root / Child / Grandchild" paths. Capped at GROUP_LIST_MAX.
function groupsOfDatabase(dbFileName: string): { uuid: string; path: string }[] {
    const db = uniqueDatabase(dbFileName);
    if (!db) return [];
    const out: { uuid: string; path: string }[] = [];
    const walk = (group: Group, ancestors: string[]) => {
        if (out.length >= GROUP_LIST_MAX) return;
        const titles = [...ancestors, group.title];
        out.push({ uuid: group.uuid, path: titles.join(" / ") });
        for (const child of group.groups) walk(child, titles);
    };
    walk(db.root, []);
    return out.slice(0, GROUP_LIST_MAX);
}

// Entries for this origin in every database whose session can serve passkeys. Each entry carries the
// session object of its database, so a create call goes to that session. Entries that already have a
// passkey, or that hold only one, are left out. Any failure gives no entries for that database.
async function existingEntryCandidates(origin: string): Promise<ExistingSource[]> {
    const fileNames = Array.from(new Set(kee.store.state.KeePassDatabases.map(d => d.fileName)));
    const perDatabase = await Promise.all(
        fileNames.map(async (dbFileName): Promise<ExistingSource[]> => {
            try {
                const session = passkeySessionForDatabase(dbFileName);
                if (!session) return [];
                const entries = await kee.KeePassRPC.findLogins(origin, null, null, dbFileName, null, null);
                return entries
                    .filter(e => e.database?.fileName === dbFileName && !Entry.hasPasskey(e) && !Entry.isPasskeyOnly(e))
                    .map(e => ({
                        entryUuid: e.uuid,
                        title: e.title,
                        username: Entry.getUsernameField(e)?.value ?? "",
                        dbFileName,
                        session
                    }));
            } catch {
                return [];
            }
        })
    );
    return perDatabase.flat();
}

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
        dialogUrl: chrome.runtime.getURL(CONSENT_PAGE_PATH),
        now: () => Date.now(),
        random: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
        digest: sha256,
        verifyEs256: verifyEs256WithWebCrypto,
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
        action: {
            setPopup: (details: { tabId: number; popup: string }) => chrome.action.setPopup(details),
            openPopup: (options: { windowId: number }) => chrome.action.openPopup(options)
        },
        dialogPath: CONSENT_PAGE_PATH,
        defaultPopup: defaultPopupPath(),
        // Only the top frame's port (frame 0) is told, and only whether a credential is available (F3).
        pageOffer: (tabId: number, available: boolean) => kee.sendSignInOffer(tabId, available),
        showPasswordMatches: (tabId: number, frameId: number) => kee.showMatchesInPopup(tabId, frameId),
        storage: {
            get: (key: string) => chrome.storage.session.get(key),
            set: (items: Record<string, unknown>) => chrome.storage.session.set(items)
        },
        sessions: () => kee.KeePassRPC.passkeySessions(),
        rpcSend: (session: object, method: string, params: unknown[]) =>
            kee.KeePassRPC.sendPasskeyRpc(session as never, method, params),
        existingEntryCandidates,
        groupsFor: groupsOfDatabase,
        rememberMruGroup: (dbFileName: string, groupUuid: string) => {
            rememberMruGroup(configManager.current, dbFileName, groupUuid);
            configManager.save();
        },
        flowEntry: (tabId: number, origin: string) => {
            const entry = signInFlow.hintFor(tabId, origin)?.entry;
            return entry ? { uuid: entry.uuid, dbFileName: entry.dbFileName } : undefined;
        },
        appReady: () => kee.store.state.connected && kee.store.state.KeePassDatabases.length > 0,
        settings: () => ({
            enabled: configManager.current.passkeysEnabled === true,
            autoUpgrade: configManager.current.passkeysAutoUpgrade === true,
            mruGroup: configManager.current.mruGroup ?? {},
            siteDisabled: (origin: string) => configManager.siteConfigFor(origin)?.passkeysDisabled === true
        }),
        filledEntry: (tabId: number, origin: string) => signInFlow.filledEntryFor(tabId, origin, UPGRADE_WINDOW_MS),
        notifyUpgrade: (rpId: string, title: string) => {
            chrome.notifications.create({
                type: "basic",
                iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                title: $STR("passkey_upgrade_notify_title"),
                message: $STRF("passkey_upgrade_notify_message", [rpId, title])
            });
        },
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
