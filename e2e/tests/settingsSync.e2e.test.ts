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
