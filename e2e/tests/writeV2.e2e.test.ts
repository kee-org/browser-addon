import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { browserAvailable } from "../harness/browserAvailable";
import { E2ESession } from "../harness/session";
import {
    clickButton,
    deleteField,
    fieldText,
    hasFieldLabel,
    hasRemoveControl,
    isFieldMarkedForRemoval,
    openEntryEditor,
    setFieldText,
    undoFieldRemoval
} from "../harness/popupDriver";
import { fieldValue, submitAndOpenPopup, submitAndSaveNew, typeInto } from "../harness/saveFlow";
import { waitFor } from "../harness/waitFor";
import { BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2 } from "../mock/keeVaultMock";
import {
    MISSING_ICON_REF,
    PLACEHOLDER_RECOVERY,
    PLACEHOLDER_USERNAME,
    RECOVERY_RESOLVED,
    RICH_ENTRY_UUID,
    WORK_COPY_UUID,
    richPersonalEntry,
    richVault,
    richVaultWithMissingIcon,
    richVaultWithPasskey,
    richVaultWithWorkCopy,
    vaultWithoutLoginEntry
} from "../mock/fixtures";

const V2 = [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2];

describe.skipIf(!browserAvailable())("write path, DTO v2 (save from the popup)", () => {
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

    it("creates a new entry from submitted credentials, with the R2 field data", async () => {
        await session.connectVault({ features: V2, databases: vaultWithoutLoginEntry() });
        const login = await session.openLoginPage("/login");
        await typeInto(login, "#username", "carol");
        await typeInto(login, "#password", "carol-pass");
        await submitAndSaveNew(session, login, "Personal");

        const call = await waitFor(() => session.mock.callsTo("AddEntry")[0], { description: "AddEntry" });
        const [dto, parentUuid, dbFileName] = call.params as any[];
        expect(dbFileName).toBe("personal.kdbx");
        expect(parentUuid).toBe("root-personal.kdbx");

        // Entry level: string enums, no uniqueID or expiry, no icon without a favicon.
        expect(dto).not.toHaveProperty("uniqueID");
        expect(dto).not.toHaveProperty("expiryTime");
        expect(dto).not.toHaveProperty("icon");
        expect(dto.behaviour).toBe("Default");
        expect(dto.authenticationMethods).toEqual(["password"]);
        expect(dto.title).toBe("Login test site");
        expect(dto.urls).toEqual(["https://login.example.com:8444/login"]);

        // Fields: the username comes first, each with the default role and page 1.
        expect(dto.fields.map((f: any) => f.valuePath)).toEqual(["UserName", "Password"]);
        const [user, pass] = dto.fields;
        expect(user.value).toBe("carol");
        expect(pass.value).toBe("carol-pass");
        for (const f of [user, pass]) {
            expect(f.name, "P2: the default fields carry no name").toBeNull();
            expect(f.page).toBe(1);
            expect(f).not.toHaveProperty("placeholderHandling");
            expect(Buffer.from(f.uuid, "base64"), "a field UUID is 16 bytes").toHaveLength(16);
            expect(Array.isArray(f.matcherConfigs)).toBe(true);
            expect(f.matcherConfigs.length).toBeGreaterThan(0);
        }
        expect(user.type).toBe("Text");
        expect(pass.type).toBe("Password");

        // Matchers: the labels and autocomplete values are cleaned. new-password, on and off are dropped.
        const autocomplete = JSON.stringify(dto.fields.map((f: any) => f.matcherConfigs));
        expect(autocomplete).not.toMatch(/"new-password"|"on"|"off"/);
        expect(pass.matcherConfigs[0].customMatcher.autocompleteValues).toEqual(["current-password"]);

        // The mock stored what the server would: the entry with a new UUID and the two fields.
        const stored = session.mock.databases[0].entries.find(e => e.title === "Login test site");
        expect(stored, "the new entry is stored").toBeDefined();
        expect(stored!.uniqueID).not.toBe("");
        expect(stored!.fields.map(f => [f.valuePath, f.storedValue])).toEqual([
            ["UserName", "carol"],
            ["Password", "carol-pass"]
        ]);
    });

    it("saves a password-only form as one Password field and no UserName", async () => {
        await session.connectVault({ features: V2, databases: vaultWithoutLoginEntry() });
        const page = await session.openLoginPage("/password-only");
        await typeInto(page, "#password", "only-pass");
        await submitAndSaveNew(session, page, "Personal");

        const call = await waitFor(() => session.mock.callsTo("AddEntry")[0], { description: "AddEntry" });
        const dto = call.params[0] as any;
        const userFields = dto.fields.filter((f: any) => f.valuePath === "UserName");
        const passFields = dto.fields.filter((f: any) => f.valuePath === "Password");
        expect(userFields, "no UserName field is sent for a password-only form").toHaveLength(0);
        expect(passFields).toHaveLength(1);
        expect(passFields[0].value).toBe("only-pass");
        expect(passFields[0].page).toBe(1);
    });

    it("saves a labelled username with no id or name as a Custom matcher with its label", async () => {
        await session.connectVault({ features: V2, databases: vaultWithoutLoginEntry() });
        const page = await session.openLoginPage("/label-only");
        await typeInto(page, "input[autocomplete=username]", "dana");
        await typeInto(page, "input[name=pass]", "dana-pass");
        await submitAndSaveNew(session, page, "Personal");

        const call = await waitFor(() => session.mock.callsTo("AddEntry")[0], { description: "AddEntry" });
        const user = (call.params[0] as any).fields.find((f: any) => f.valuePath === "UserName");
        expect(user.value).toBe("dana");
        const matcher = user.matcherConfigs[0];
        expect(matcher.matcherType ?? "Custom").toBe("Custom");
        expect(matcher.customMatcher.labels).toEqual(["Account name"]);
        expect(matcher.customMatcher.ids ?? []).toEqual([]);
        expect(matcher.customMatcher.names ?? []).toEqual([]);
    });

    it("updates an entry after a password change, keeping the placeholder and the page 2 field", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const [dto, oldUuid, urlMergeMode, dbFileName] = call.params as any[];
        expect(oldUuid).toBe(RICH_ENTRY_UUID);
        expect(dbFileName).toBe("personal.kdbx");
        expect(urlMergeMode).toBe(2);
        expect(dto).not.toHaveProperty("uniqueID");
        expect(dto).not.toHaveProperty("expiryTime");

        const byPath = (path: string) => dto.fields.find((f: any) => f.valuePath === path);
        // The username is sent as its resolved text, so the server keeps the stored placeholder.
        expect(byPath("UserName").value).toBe("alice");
        expect(byPath("Password").value).toBe("new-pass");

        const recovery = dto.fields.find((f: any) => f.valuePath === ".");
        expect(recovery.value).toBe(PLACEHOLDER_RECOVERY);
        expect(recovery.page).toBe(2);
        expect(recovery.placeholderHandling).toBe("Enabled");
        expect(recovery.uuid).toBe("cmVjb3ZlcnktZmllbGQtMDA3");
        expect(recovery.matcherConfigs).toEqual(richPersonalEntry().fields[2].matcherConfigs);

        // Stored state: the placeholder survives, and the new password is stored.
        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.fields.find(f => f.valuePath === "UserName")!.storedValue).toBe(PLACEHOLDER_USERNAME);
        expect(stored.fields.find(f => f.valuePath === "Password")!.resolvedValue).toBe("new-pass");
        expect(stored.fields.find(f => f.valuePath === ".")!.storedValue).toBe(PLACEHOLDER_RECOVERY);

        // Read back: a new visit to the login page autofills the new password.
        const again = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(again, "#password")) === "new-pass", {
            description: "the updated password to be autofilled"
        });
    });

    // C4: the server's authenticationMethods are passthrough. An update sends back the stored value, so a
    // passkey entry is not rewritten as password-only.
    it("C4: an update sends back the entry's stored authentication methods, passkey included", async () => {
        await session.connectVault({ features: V2, databases: richVaultWithPasskey() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const dto = call.params[0] as any;
        expect(dto.authenticationMethods).toEqual(["password", "passkey"]);

        // The mock applies the incoming methods on UpdateEntry, as both servers do, so the stored entry keeps them.
        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.authenticationMethods).toEqual(["password", "passkey"]);
    });

    it("keeps the page 2 field's raw placeholder when the page's DOM field matches it", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/recovery-login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        // The recovery field is filled with the resolved text, so the value is unchanged.
        await typeInto(login, "input[name=recovery]", RECOVERY_RESOLVED);
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const dto = call.params[0] as any;
        const recovery = dto.fields.find((f: any) => f.valuePath === ".");
        expect(recovery.value).toBe(PLACEHOLDER_RECOVERY);
        // This field comes from the page, whose label is "Recovery code " with the markup's trailing
        // space. The v2 write trims it.
        expect(recovery.name).toBe("Recovery code");
        expect(recovery.page).toBe(2);
        expect(recovery.placeholderHandling).toBe("Enabled");
        // The DOM field's matcher replaces the modelled members, so the stored values that Kee does
        // not model (the second id, the match logic, weight and action) must still be there.
        const matcher = recovery.matcherConfigs[0];
        expect(matcher.customMatcher.matchLogic).toBe("All");
        expect(matcher.weight).toBe(5);
        expect(matcher.actionOnMatch).toBe("WeightedMatch");
        expect(matcher.customMatcher.ids).toContain("recovery");
    });

    it("sends an edited page 2 field's new value with its page, placeholder handling and matchers", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await setFieldText(popup, "Recovery code", "recovery-2");
        expect(await fieldText(popup, "Recovery code")).toBe("recovery-2");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const recovery = (call.params[0] as any).fields.find((f: any) => f.valuePath === ".");
        expect(recovery.value).toBe("recovery-2");
        expect(recovery.page).toBe(2);
        expect(recovery.placeholderHandling).toBe("Enabled");
        expect(recovery.matcherConfigs).toEqual(richPersonalEntry().fields[2].matcherConfigs);
    });

    it("updates an entry from the second database, sending that database's file name", async () => {
        await session.connectVault({ features: V2, databases: richVaultWithWorkCopy() });
        const login = await session.openLoginPage("/login");
        // Two entries match the page, so nothing is autofilled. The password is typed in full.
        await typeInto(login, "#username", "bob");
        await typeInto(login, "#password", "work-new");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "copy", st => (st.searchResults ?? []).some((r: any) => r.title === "Work login copy"));
        await openEntryEditor(popup, "Work login copy");
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const [dto, oldUuid, , dbFileName] = call.params as any[];
        expect(oldUuid).toBe(WORK_COPY_UUID);
        expect(dbFileName).toBe("work.kdbx");
        expect(dto.fields.find((f: any) => f.valuePath === "Password").value).toBe("work-new");

        const work = session.mock.databases[1].entries.find(e => e.uniqueID === WORK_COPY_UUID)!;
        expect(work.fields.find(f => f.valuePath === "Password")!.storedValue).toBe("work-new");
        // The entry in the first database is untouched.
        const personal = session.mock.databases[0].entries.find(e => e.title === "Personal login")!;
        expect(personal.fields.find(f => f.valuePath === "Password")!.storedValue).toBe("personal-pass");
        expect(session.mock.callsTo("UpdateEntry")).toHaveLength(1);
    });

    it("removes a stored field the user deleted, because an update replaces all fields", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        // Remove only marks the field. It is still in the editor, disabled, until the entry is saved.
        await deleteField(popup, "Recovery code");
        await waitFor(() => isFieldMarkedForRemoval(popup, "Recovery code"), { description: "the field marked for removal" });
        expect(session.mock.callsTo("UpdateEntry")).toHaveLength(0);
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const dto = call.params[0] as any;
        expect(dto.fields.some((f: any) => f.valuePath === ".")).toBe(false);
        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.fields.some(f => f.valuePath === ".")).toBe(false);
        expect(stored.fields.find(f => f.valuePath === "Password")!.resolvedValue).toBe("new-pass");
    });

    it("keeps a field whose removal was undone before the update", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        const recoveryBefore = await fieldText(popup, "Recovery code");
        await deleteField(popup, "Recovery code");
        await waitFor(() => isFieldMarkedForRemoval(popup, "Recovery code"), { description: "the field marked for removal" });
        await undoFieldRemoval(popup, "Recovery code");
        await waitFor(async () => !(await isFieldMarkedForRemoval(popup, "Recovery code")), {
            description: "the field restored"
        });
        expect(await fieldText(popup, "Recovery code")).toBe(recoveryBefore);
        await clickButton(popup, "Update");

        const call = await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });
        const recovery = (call.params[0] as any).fields.find((f: any) => f.valuePath === ".");
        expect(recovery).toBeDefined();
        expect(recovery.page).toBe(2);
        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.fields.some(f => f.valuePath === ".")).toBe(true);
    });

    it("gives the username and password no remove control", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await waitFor(() => hasFieldLabel(popup, "Recovery code"), { description: "the editor's fields" });

        // The username is labelled with the page's own field name ("Email" here), so it is found
        // by position: it is the first text field, which is what makes it the username.
        expect(await hasFieldLabel(popup, "Email")).toBe(true);
        expect(await hasRemoveControl(popup, "Email")).toBe(false);
        expect(await hasRemoveControl(popup, "Password")).toBe(false);
        // A field that is not a default one still has its remove control.
        expect(await hasRemoveControl(popup, "Recovery code")).toBe(true);
    });

    // The server's UpdateEntry treats an omitted icon as "unchanged" (KEEPASSRPC_ICON_PRESERVE_ON_UPDATE.md).
    // The popup sends an icon only when it has favicon data or the entry's icon was resolved.
    it("an update keeps the stored icon when the entry's icon could not be resolved", async () => {
        await session.connectVault({ features: V2, databases: richVaultWithMissingIcon() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");
        await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });

        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.iconRefId, "the stored icon reference is kept").toBe(MISSING_ICON_REF);
    });

    it("an update keeps a resolved stored icon when the page has no favicon", async () => {
        await session.connectVault({ features: V2, databases: richVault() });
        const login = await session.openLoginPage("/login");
        await waitFor(async () => (await fieldValue(login, "#password")) === "personal-pass", {
            description: "autofill from the stored entry"
        });
        await typeInto(login, "#password", "new-pass");
        const popup = await submitAndOpenPopup(session, login);
        await session.search(popup, "personal", st => (st.searchResults ?? []).some((r: any) => r.title === "Personal login"));
        await openEntryEditor(popup, "Personal login");
        await clickButton(popup, "Update");
        await waitFor(() => session.mock.callsTo("UpdateEntry")[0], { description: "UpdateEntry" });

        const stored = session.mock.databases[0].entries.find(e => e.uniqueID === RICH_ENTRY_UUID)!;
        expect(stored.iconRefId, "the stored icon reference is kept").toBe("AB12");
    });
});
