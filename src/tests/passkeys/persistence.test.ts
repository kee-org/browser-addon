import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHarness, bridgeSender, createOpts, dialogSender, enc, fakePort, goodHints, settle, bytesOf } from "./harness/backgroundHarness";
import { MINIMAL_RECORD_KEYS, PasskeyState } from "../../background/passkeys/PasskeyRequest";
import { PASSKEY_REQUESTS_KEY } from "../../background/passkeys/PasskeyManager";

const here = dirname(fileURLToPath(import.meta.url));
const passkeyDir = join(here, "..", "..", "background", "passkeys");

describe("F-12 / SI-23: what is persisted to chrome.storage.session", () => {
    it("F-12: every persisted record has exactly the minimal key set, and no challenge, user, candidate or database data", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        const opts = createOpts({ userName: "secret-user-name@example.com" });
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts, hints: goodHints() });
        await settle();
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        const win = h.windowsCreated[0];
        const dialog = fakePort(dialogSender(win.id, win.url));
        h.manager.onDialogPort(dialog);
        dialog.emit({ kind: "hello", token: win.url.split("#t=")[1] });
        await settle();

        const stored = h.storageData[PASSKEY_REQUESTS_KEY] as Record<string, Record<string, unknown>>;
        const records = Object.values(stored);
        expect(records).toHaveLength(1);
        expect(Object.keys(records[0]).sort()).toEqual([...MINIMAL_RECORD_KEYS].sort());
        expect(records[0]).toMatchObject({ op: "create", state: PasskeyState.AwaitingUser, dialogWindowId: win.id });
        // SI-14: request ids are 128-bit values (22 base64url characters).
        expect(Object.keys(stored)[0]).toHaveLength(22);

        const text = JSON.stringify(h.storageData);
        expect(text).not.toContain(opts.challenge);
        expect(text).not.toContain("secret-user-name");
        expect(text).not.toContain(enc(bytesOf(8, 5)));
        expect(text).not.toContain("clientDataJSON");
        expect(text).not.toContain("token");
    });

    it("F-12: a terminal request is removed from storage (only non-terminal records remain)", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        bridge.emit({ kind: "refused", callId: 1 });
        await settle();
        expect(Object.keys((h.storageData[PASSKEY_REQUESTS_KEY] as object) ?? {})).toHaveLength(0);
    });
});

describe("SI-23: after a worker restart nothing is resumed", () => {
    it("closes a stale consent window, notifies the user if a create was signing, and clears the records", async () => {
        const h = buildHarness();
        h.storageData[PASSKEY_REQUESTS_KEY] = {
            "req-1": { requestId: "req-1", op: "create", rpId: "login.example.com", state: "signing", tabId: 7, dialogWindowId: 555, createdAt: 1, expiresAt: 2 },
            "req-2": { requestId: "req-2", op: "get", rpId: "other.example.com", state: "awaitingUser", tabId: 8, dialogWindowId: null, createdAt: 1, expiresAt: 2 }
        };
        await h.manager.restoreAfterRestart();
        expect(h.windowsRemoved).toEqual([555]);
        expect(h.notified).toEqual(["login.example.com"]);
        expect(h.storageData[PASSKEY_REQUESTS_KEY]).toEqual({});
    });

    it("a notification that throws during restart cleanup does not stop the other records being cleaned", async () => {
        const h = buildHarness({
            notifyPossibleSave: () => {
                throw new Error("notifications unavailable");
            }
        } as any);
        h.storageData[PASSKEY_REQUESTS_KEY] = {
            "req-1": { requestId: "req-1", op: "create", rpId: "login.example.com", state: "signing", tabId: 7, dialogWindowId: 555, createdAt: 1, expiresAt: 2 },
            "req-2": { requestId: "req-2", op: "get", rpId: "other.example.com", state: "awaitingUser", tabId: 8, dialogWindowId: 556, createdAt: 1, expiresAt: 2 }
        };
        await expect(h.manager.restoreAfterRestart()).resolves.toBeUndefined();
        expect(h.windowsRemoved).toEqual([555, 556]);
    });

    it("a restart before a dialog was shown leaves nothing to clean up", async () => {
        const h = buildHarness();
        await h.manager.restoreAfterRestart();
        expect(h.windowsRemoved).toEqual([]);
        expect(h.notified).toEqual([]);
    });
});

describe("static checks on src/background/passkeys (SI-23, F-12, F-18, SI-25)", () => {
    const files = readdirSync(passkeyDir).filter(f => f.endsWith(".ts"));
    const sources = files.map(f => ({ f, text: readFileSync(join(passkeyDir, f), "utf8") }));

    it("F-12: chrome.storage.session.setAccessLevel is never called", () => {
        for (const { f, text } of sources) expect(text, f).not.toContain("setAccessLevel");
    });

    it("F-18: the passkey scripts are never injected with executeScript (no call sites)", () => {
        for (const { f, text } of sources) expect(text, f).not.toMatch(/\.executeScript\s*\(/);
    });

    it("SI-25: no module logs with console (KeeLog only)", () => {
        for (const { f, text } of sources) expect(text, f).not.toMatch(/console\./);
    });

    it("SI-13: no passkey module touches the tab state or the store (passkey ports stay out of framePorts)", () => {
        for (const { f, text } of sources) {
            expect(text, f).not.toMatch(/framePorts|initialState/);
        }
    });

    it("F-10 / 9.6: no code routes passkey RPCs by file name", () => {
        for (const { f, text } of sources) expect(text, f).not.toContain("sessionManagerForFilename");
    });
});

describe("SI-14", () => {
    it("SI-14: the request id is a 128-bit background-generated value (22 base64url characters) and never reaches the page", async () => {
        const h = buildHarness();
        const bridge = fakePort(bridgeSender());
        h.manager.onBridgePort(bridge);
        bridge.emit({ kind: "begin", callId: 1, op: "create", opts: createOpts(), hints: goodHints() });
        await settle();
        bridge.emit({ kind: "claimed", callId: 1 });
        await settle();
        const requestId = Object.keys(h.storageData[PASSKEY_REQUESTS_KEY] as object)[0];
        expect(requestId).toHaveLength(22);
        expect(JSON.stringify(bridge.posted)).not.toContain(requestId);
    });
});
