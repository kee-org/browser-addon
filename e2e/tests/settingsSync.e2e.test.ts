import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { quietWindow, waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

// The mock saves and signals after every UpdateAddonSettings, as Kee Vault 2 does. The profile is new, so it has no
// mruGroup, which used to make every comparison with the vault's settings fail.
describe.skipIf(!browserAvailable())("settings sync", () => {
    let session: E2ESession;

    beforeAll(async () => {
        session = await E2ESession.start();
    }, 120000);

    afterAll(async () => {
        await session?.close();
    });

    afterEach(async () => {
        await session.endTest();
    });

    // Firefox reports a storage change for every save, Chromium only when a value changed. The loop needs the former,
    // so every save also writes a new number here.
    async function reportEverySaveAsAChange() {
        await session.serviceWorkerEval(`(() => {
            if (globalThis.__e2eSaves !== undefined) return;
            globalThis.__e2eSaves = 0;
            const area = chrome.storage.local;
            const set = area.set.bind(area);
            area.set = values => set({ ...values, e2eSaves: ++globalThis.__e2eSaves });
        })()`);
        expect(await session.serviceWorkerEval("globalThis.__e2eSaves")).toBeGreaterThanOrEqual(0);
    }

    async function expectSettled() {
        await quietWindow(1500);
        const settled = session.mock.callsTo("UpdateAddonSettings").length;
        // The database refresh that every save causes. It must not cause another save.
        session.mock.signal(8);
        await quietWindow(1500);
        expect(session.mock.callsTo("UpdateAddonSettings").length).toBe(settled);
        expect(settled).toBeLessThanOrEqual(2);
    }

    it("a new profile stores its settings in an empty vault and then stops", async () => {
        await reportEverySaveAsAChange();
        await session.connectVault({ features: V2, addonSettings: { settings: {}, version: -1 } });
        await waitFor(() => session.mock.callsTo("UpdateAddonSettings").length > 0, {
            description: "the settings to be stored"
        });
        await expectSettled();
        expect(session.mock.addonSettings.version).toBe(8);
    });

    // The config as stored in the extension's local storage
    async function storedConfig(): Promise<any> {
        return session.serviceWorkerEval(`(async () => {
            const all = await chrome.storage.local.get(null);
            let text = "";
            for (let i = 0; i < all.keeConfigPageCount; i++) text += all["keeConfigPage" + i];
            return JSON.parse(text);
        })()`);
    }

    // A change to a setting, as the settings page makes it: the config is stored, and every context reloads it
    async function changeSettings(changes: Record<string, unknown>) {
        const config = { ...(await storedConfig()), ...changes };
        await session.serviceWorkerEval(
            `chrome.storage.local.set({ keeConfigPageCount: 1, keeConfigPage0: ${JSON.stringify(JSON.stringify(config))} }).then(() => true)`
        );
    }

    function sentWith(key: string, value: unknown) {
        return session.mock.callsTo("UpdateAddonSettings").filter(c => (c.params as any)?.[0]?.[key] === value);
    }

    // The browser profile, and so the config, is kept from one test to the next: each test flips a setting from the
    // value it finds.
    it("sends nothing to a locked Kee Vault 2 that reports no settings stored, and sends once it is unlocked", async () => {
        await reportEverySaveAsAChange();
        await session.connectVault({ features: V2, addonSettings: { settings: {}, version: -1 }, locked: true });
        const changed = !(await storedConfig()).saveFavicons;
        await changeSettings({ saveFavicons: changed });
        await quietWindow(1500);
        expect(session.mock.callsTo("UpdateAddonSettings")).toHaveLength(0);

        session.mock.locked = false;
        session.mock.signal(4);
        await waitFor(() => session.mock.callsTo("UpdateAddonSettings").length > 0, { description: "the settings to be stored" });
        await expectSettled();
        expect(session.mock.addonSettings.settings.saveFavicons).toBe(changed);
    });

    it("applies and sends nothing while a Kee Vault 2 never unlocked leaves out the config", async () => {
        await reportEverySaveAsAChange();
        const before = (await storedConfig()).saveFavicons;
        await session.connectVault({
            features: V2,
            addonSettings: { settings: { saveFavicons: !before }, version: 8 },
            locked: true,
            settingsKnown: false
        });
        await quietWindow(1500);
        expect(session.mock.callsTo("UpdateAddonSettings")).toHaveLength(0);
        expect((await storedConfig()).saveFavicons).toBe(before);

        session.mock.locked = false;
        session.mock.settingsKnown = true;
        session.mock.signal(4);
        await waitFor(async () => (await storedConfig()).saveFavicons === !before, {
            description: "the vault's settings to be applied"
        });
        await expectSettled();
    });

    it("keeps a setting changed while the vault was locked and sends it once the vault is unlocked", async () => {
        await reportEverySaveAsAChange();
        await session.connectVault({ features: V2, addonSettings: { settings: {}, version: -1 } });
        await waitFor(() => session.mock.callsTo("UpdateAddonSettings").length > 0, { description: "the settings to be stored" });
        await expectSettled();
        const changed = !session.mock.addonSettings.settings.saveFavicons;

        session.mock.locked = true;
        session.mock.signal(8);
        await quietWindow(1500);
        await changeSettings({ saveFavicons: changed });
        // A refresh while locked brings the settings the vault had when it was open: they must not undo the change
        session.mock.signal(8);
        await quietWindow(1500);
        expect(sentWith("saveFavicons", changed)).toHaveLength(0);
        expect((await storedConfig()).saveFavicons).toBe(changed);

        session.mock.locked = false;
        session.mock.signal(4);
        await waitFor(() => sentWith("saveFavicons", changed).length > 0, { description: "the change to be stored" });
        await expectSettled();
        expect(session.mock.addonSettings.settings.saveFavicons).toBe(changed);
        expect((await storedConfig()).saveFavicons).toBe(changed);
    });

    it("does not keep sending when the vault holds a setting from another version", async () => {
        await reportEverySaveAsAChange();
        await session.connectVault({
            features: V2,
            addonSettings: { settings: { settingFromTheFuture: true, saveFavicons: false }, version: 8 }
        });
        await expectSettled();
        expect(session.mock.addonSettings.settings.settingFromTheFuture).toBe(true);
    });
});
