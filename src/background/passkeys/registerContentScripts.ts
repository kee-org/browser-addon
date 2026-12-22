// Dynamic registration of the two passkey content scripts (PASSKEYS_PLAN 13.1, F-18). The scripts are
// never listed in the manifest and are never injected with executeScript. Registration follows the
// passkeysEnabled setting. Every supported browser accepts world "MAIN", so there is no fallback.

import { KeeLog } from "../../common/Logger";
import { KEE_VAULT_URL_PATTERNS } from "../../common/vaultUrls";

export const BRIDGE_SCRIPT_ID = "kee-passkeys-bridge";
export const MAIN_SCRIPT_ID = "kee-passkeys-main";
// Written by Kee versions that could not register the MAIN-world script. Nothing reads it any more.
// It is removed on every start so old installs do not keep it.
const LEGACY_UNAVAILABLE_REASON_KEY = "passkeysUnavailableReason";

// Top-level http(s) documents only (F-18: IP literals always fall through, so they are not injected).
export const PASSKEY_MATCHES = ["https://*/*", "http://localhost/*", "http://*.localhost/*"];

// Kee Vault pages never get the scripts (the shared list in src/common/vaultUrls.ts).
export const PASSKEY_EXCLUDE_MATCHES = [...KEE_VAULT_URL_PATTERNS];

export interface PasskeyScriptDefinition {
    id: string;
    js: string[];
    world: "ISOLATED" | "MAIN";
    matches: string[];
    excludeMatches: string[];
    allFrames: boolean;
    runAt: "document_start";
    persistAcrossSessions: boolean;
}

export function passkeyScriptDefinitions(): PasskeyScriptDefinition[] {
    const common = {
        matches: PASSKEY_MATCHES,
        excludeMatches: PASSKEY_EXCLUDE_MATCHES,
        allFrames: false,
        runAt: "document_start" as const,
        persistAcrossSessions: true
    };
    return [
        { id: BRIDGE_SCRIPT_ID, js: ["dist/passkeys/bridge.global.js"], world: "ISOLATED", ...common },
        { id: MAIN_SCRIPT_ID, js: ["dist/passkeys/main.global.js"], world: "MAIN", ...common }
    ];
}

// The subset of chrome.scripting used here.
export interface ScriptingApi {
    getRegisteredContentScripts(filter: { ids: string[] }): Promise<PasskeyScriptDefinition[]>;
    registerContentScripts(scripts: PasskeyScriptDefinition[]): Promise<void>;
    updateContentScripts(scripts: PasskeyScriptDefinition[]): Promise<void>;
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
}

export interface SettingsStorageApi {
    remove(keys: string[]): Promise<void>;
}

export type PasskeyRegistrationResult = "registered" | "disabled" | "failed";

const ALL_IDS = [BRIDGE_SCRIPT_ID, MAIN_SCRIPT_ID];

async function quietly(action: () => Promise<unknown>): Promise<void> {
    try {
        await action();
    } catch {
        // Nothing registered under these ids, or the browser refused: both are fine here.
    }
}

// The fields that decide whether a stored registration is the one we want.
function sameDefinition(stored: PasskeyScriptDefinition, wanted: PasskeyScriptDefinition): boolean {
    const pick = (d: PasskeyScriptDefinition) =>
        JSON.stringify([d.js, d.world, d.matches, d.excludeMatches, d.allFrames, d.runAt]);
    return pick(stored) === pick(wanted);
}

async function applyWanted(api: ScriptingApi): Promise<void> {
    const wanted = passkeyScriptDefinitions();
    const stored = await api.getRegisteredContentScripts({ ids: ALL_IDS });
    const byId = new Map(stored.map(s => [s.id, s]));
    const toAdd = wanted.filter(d => !byId.has(d.id));
    const toUpdate = wanted.filter(d => byId.has(d.id) && !sameDefinition(byId.get(d.id), d));
    if (toAdd.length > 0) await api.registerContentScripts(toAdd);
    if (toUpdate.length > 0) await api.updateContentScripts(toUpdate);
}

// Idempotent. Called at every worker start, on install, and when the setting changes. Never throws:
// the worker start-up waits for this, and a failure here must not stop Kee starting.
export async function ensurePasskeyScriptsRegistered(
    api: ScriptingApi,
    storage: SettingsStorageApi,
    enabled: boolean
): Promise<PasskeyRegistrationResult> {
    await quietly(() => storage.remove([LEGACY_UNAVAILABLE_REASON_KEY]));
    if (!enabled) {
        await quietly(() => api.unregisterContentScripts({ ids: ALL_IDS }));
        return "disabled";
    }
    try {
        await applyWanted(api);
        return "registered";
    } catch (e) {
        // Leave neither script registered rather than one without the other.
        KeeLog.error("Failed to register the passkey content scripts", e);
        await quietly(() => api.unregisterContentScripts({ ids: ALL_IDS }));
        return "failed";
    }
}
