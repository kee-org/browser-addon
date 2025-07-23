import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";

// Which DTO version the extension uses is decided by the features the server advertises
// (src/common/FeatureFlags.ts: serverSupportsDtoV2 requires KPRPC_FEATURE_DTO_V2_R2).

const V1_METHODS = ["GetAllDatabases", "FindLogins", "AddLogin", "UpdateLogin"];
const V2_METHODS = ["AllDatabasesAndIcons", "AllDatabases", "FindEntries", "AddEntry", "UpdateEntry", "AllIcons"];

describe.skipIf(!browserAvailable())("gating: DTO v1 or v2 from the advertised features", () => {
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

    // Kee Vault 1 (no DTO_V2_R2) still connects in v1 mode during the Kee Vault 2 rollout
    // (FeatureFlags.requiredEventSession).
    it("uses only v1 methods when the server advertises DTO_V2 but not DTO_V2_R2", async () => {
        await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2] });
        await session.openLoginPage("/login");

        const find = await waitFor(() => session.mock.callsTo("FindLogins")[0], {
            description: "a FindLogins call for the login page"
        });
        expect(session.mock.callsTo("GetAllDatabases").length).toBeGreaterThan(0);
        expect(JSON.stringify(find.params)).toContain("login.example.com");

        const methods = session.mock.methodsCalled();
        for (const method of V2_METHODS) {
            expect(methods, `${method} must not be called`).not.toContain(method);
        }
    });

    it("uses v2 methods when the server also advertises DTO_V2_R2, and no v1 methods", async () => {
        await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2] });
        await session.openLoginPage("/login");

        const find = await waitFor(() => session.mock.callsTo("FindEntries")[0], {
            description: "a FindEntries call for the login page"
        });
        expect(JSON.stringify(find.params)).toContain("login.example.com");

        // AllDatabasesAndIcons is what the extension calls for the database list in v2 mode
        // (src/background/jsonrpcClient.ts getAllDatabases). Its only parameter is `false`.
        const lists = session.mock.callsTo("AllDatabasesAndIcons");
        expect(lists.length).toBeGreaterThan(0);
        for (const call of lists) expect(call.params).toEqual([false]);
        expect(session.mock.callsTo("AllDatabases")).toHaveLength(0);

        const methods = session.mock.methodsCalled();
        for (const method of V1_METHODS) {
            expect(methods, `${method} must not be called`).not.toContain(method);
        }
    });

    it("sends a database refresh when KeePass signals that a database was opened", async () => {
        await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2] });
        const before = session.mock.callsTo("AllDatabasesAndIcons").length;

        await session.signal(4);

        await waitFor(() => session.mock.callsTo("AllDatabasesAndIcons").length > before, {
            description: "a database refresh after the KPRPCListener signal"
        });
    });
});
