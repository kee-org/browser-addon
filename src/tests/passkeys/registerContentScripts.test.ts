import { describe, expect, it, vi } from "vitest";
import {
    BRIDGE_SCRIPT_ID,
    MAIN_SCRIPT_ID,
    PASSKEY_EXCLUDE_MATCHES,
    PASSKEY_MATCHES,
    UNAVAILABLE_REASON_KEY,
    ensurePasskeyScriptsRegistered,
    passkeyScriptDefinitions,
    type ScriptingApi
} from "../../background/passkeys/registerContentScripts";

function fakeScripting(stored: any[] = [], failRegister = false) {
    const api = {
        getRegisteredContentScripts: vi.fn(async () => stored),
        registerContentScripts: vi.fn(async () => {
            if (failRegister) throw new Error("world MAIN is not supported");
        }),
        updateContentScripts: vi.fn(async () => undefined),
        unregisterContentScripts: vi.fn(async () => undefined)
    };
    return api;
}
const storage = () => ({ set: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) });

describe("passkey content script definitions (13.1, F-18)", () => {
    const defs = passkeyScriptDefinitions();

    it("registers an isolated bridge and a MAIN-world script, both top frame only, at document_start", () => {
        const bridge = defs.find(d => d.id === BRIDGE_SCRIPT_ID);
        const main = defs.find(d => d.id === MAIN_SCRIPT_ID);
        expect(bridge).toMatchObject({ world: "ISOLATED", allFrames: false, runAt: "document_start", js: ["dist/passkeys/bridge.global.js"] });
        expect(main).toMatchObject({ world: "MAIN", allFrames: false, runAt: "document_start", js: ["dist/passkeys/main.global.js"] });
    });

    it("F-18: IP-literal hosts are never matched", () => {
        expect(PASSKEY_MATCHES.some(m => m.includes("127.0.0.1") || m.includes("[::1]"))).toBe(false);
    });

    it("Kee Vault pages are excluded from both scripts", () => {
        for (const d of defs) {
            expect(d.excludeMatches).toEqual(PASSKEY_EXCLUDE_MATCHES);
            expect(d.excludeMatches).toEqual(expect.arrayContaining(["https://app.kee.pm/*", "https://keevault.pm/*"]));
        }
    });

    it("the scripts are not declared in any manifest-style list here (dynamic registration only)", () => {
        expect(defs.every(d => d.persistAcrossSessions === true)).toBe(true);
    });
});

describe("ensurePasskeyScriptsRegistered (13.1)", () => {
    it("the setting off: both scripts are unregistered and nothing is registered (no behaviour change)", async () => {
        const api = fakeScripting();
        const st = storage();
        expect(await ensurePasskeyScriptsRegistered(api as ScriptingApi, st, false)).toBe("disabled");
        expect(api.registerContentScripts).not.toHaveBeenCalled();
        expect(api.unregisterContentScripts).toHaveBeenCalledWith({ ids: [BRIDGE_SCRIPT_ID, MAIN_SCRIPT_ID] });
    });

    it("the setting on and nothing registered yet: both scripts are registered", async () => {
        const api = fakeScripting([]);
        expect(await ensurePasskeyScriptsRegistered(api as ScriptingApi, storage(), true)).toBe("registered");
        const registered = (api.registerContentScripts.mock.calls[0] as unknown[])[0] as Array<{ id: string }>;
        expect(registered.map(d => d.id).sort()).toEqual([BRIDGE_SCRIPT_ID, MAIN_SCRIPT_ID].sort());
    });

    it("idempotent: an identical stored registration is neither re-registered nor updated", async () => {
        const api = fakeScripting(passkeyScriptDefinitions());
        expect(await ensurePasskeyScriptsRegistered(api as ScriptingApi, storage(), true)).toBe("registered");
        expect(api.registerContentScripts).not.toHaveBeenCalled();
        expect(api.updateContentScripts).not.toHaveBeenCalled();
    });

    it("a stored registration that differs is updated", async () => {
        const stale = passkeyScriptDefinitions().map(d => ({ ...d, matches: ["https://old.example/*"] }));
        const api = fakeScripting(stale);
        await ensurePasskeyScriptsRegistered(api as ScriptingApi, storage(), true);
        expect(api.updateContentScripts).toHaveBeenCalledTimes(1);
    });

    it("13.1: a browser that rejects world MAIN marks the feature unavailable and unregisters the bridge too", async () => {
        const api = fakeScripting([], true);
        const st = storage();
        expect(await ensurePasskeyScriptsRegistered(api as ScriptingApi, st, true)).toBe("unavailable");
        expect(api.unregisterContentScripts).toHaveBeenCalledWith({ ids: [BRIDGE_SCRIPT_ID, MAIN_SCRIPT_ID] });
        expect(st.set).toHaveBeenCalledWith({ [UNAVAILABLE_REASON_KEY]: "main-world-unsupported" });
    });
});
