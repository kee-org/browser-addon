import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import { clickButton, openEntryEditor } from "../harness/popupDriver";
import { fieldValue, submitAndOpenPopup, submitAndSaveNew, typeInto } from "../harness/saveFlow";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES } from "../mock/keeVaultMock";
import { keeVaultVault, keeVaultVaultElsewhere } from "../mock/fixtures";

// Kee Vault (and KeePassRPC before DTO v2 R2) saves with the v1 methods. The entry has the legacy
// shape: formFieldList with FFT types, page -1 and the four automation flags.
const V1 = [...BASE_FEATURES];

// The v1 wire shape must not carry any v2 member.
const V2_ONLY_MEMBERS = ["fields", "behaviour", "authenticationMethods", "matcherConfigs", "valuePath", "kprpcV2"];

// Kee Vault 1 still uses DTO v1. Event sessions don't need DTO_V2_R2
// (FeatureFlags.requiredEventSession) during the Kee Vault 2 rollout. Remove with that list.
describe("write path, DTO v1 (Kee Vault)", () => {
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

    it("creates an entry with AddLogin, using FFT types, page -1 and the page-derived display names unchanged", async () => {
        await session.connectVault({ features: V1, databases: keeVaultVaultElsewhere() });
        const login = await session.openLoginPage("/login");
        await typeInto(login, "#username", "carol");
        await typeInto(login, "#password", "carol-pass");
        await submitAndSaveNew(session, login, "Kee Vault");

        const call = await waitFor(() => session.mock.callsTo("AddLogin")[0], { description: "AddLogin" });
        const [dto, parentUuid, dbFileName] = call.params as any[];
        expect(dbFileName).toBe("kee-vault-main");
        expect(parentUuid).toBe("root-kee-vault-main");

        for (const member of V2_ONLY_MEMBERS) expect(dto, `no ${member} in a v1 entry`).not.toHaveProperty(member);
        expect(dto).toEqual(
            expect.objectContaining({
                alwaysAutoFill: expect.any(Boolean),
                neverAutoFill: expect.any(Boolean),
                uRLs: expect.any(Array)
            })
        );

        const user = dto.formFieldList.find((f: any) => f.type === "FFTusername");
        const pass = dto.formFieldList.find((f: any) => f.type === "FFTpassword");
        // Characterisation of the released v1 behaviour: a field taken from the page is sent under its
        // label text exactly as the page has it (including the markup's trailing space). Kee must not
        // normalise v1 display names, because existing Kee Vault and KeePassRPC v1 data depends on them.
        expect(user.displayName).toBe("Email ");
        expect(user.value).toBe("carol");
        expect(pass.displayName).toBe("Password ");
        expect(pass.value).toBe("carol-pass");
        for (const f of [user, pass]) expect(f.page).toBe(-1);

        // The mock stored the username and password as KeePass's own fields.
        const stored = session.mock.databases[0].entries.find(e => e.title === "Login test site");
        expect(stored!.fields.map(f => [f.valuePath, f.storedValue])).toEqual([
            ["UserName", "carol"],
            ["Password", "carol-pass"]
        ]);
    });

    it("updates a Kee Vault entry with UpdateLogin, sending the page-derived display names unchanged", async () => {
        await session.connectVault({ features: V1, databases: keeVaultVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "v4ult-pass", {
            description: "autofill from the Kee Vault entry"
        });
        await typeInto(login, "#password", "v1-new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "vault", st => (st.searchResults ?? []).some((r: any) => r.title === "Vault login"));
        await openEntryEditor(popup, "Vault login");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateLogin")[0], { description: "UpdateLogin" });
        const [dto, oldUuid, urlMergeMode, dbFileName] = call.params as any[];
        expect(oldUuid).toBe("a2VldmF1bHQtZW50cnktMDAx");
        expect(dbFileName).toBe("kee-vault-main");
        expect(urlMergeMode).toBe(2);
        for (const member of V2_ONLY_MEMBERS) expect(dto).not.toHaveProperty(member);
        const pass = dto.formFieldList.find((f: any) => f.type === "FFTpassword");
        // Same characterisation as in the AddLogin test: the label is sent as the page has it.
        expect(pass.displayName).toBe("Password ");
        expect(pass.value).toBe("v1-new-pass");
        expect(pass.page).toBe(-1);

        // The popup puts the page title in the title field, so the entry is found by its UUID.
        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === oldUuid)!;
        expect(stored.fields.find(f => f.valuePath === "Password")!.storedValue).toBe("v1-new-pass");
        expect(stored.fields.find(f => f.valuePath === "UserName")!.storedValue).toBe("erin@example.com");
    });
});
