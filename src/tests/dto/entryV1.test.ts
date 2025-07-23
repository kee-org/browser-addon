import { describe, expect, it } from "vitest";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { Entry } from "../../common/model/Entry";
import { Field } from "../../common/model/Field";
import { DatabaseSummaryDto, EntryDto } from "../../common/model/KPRPCDTOs";
import findLoginsKeePassRpc from "./fixtures/findLogins-v1-keepassrpc.json";
import findLoginsKeeVault from "./fixtures/findLogins-v1-keevault.json";

// v1 FindLogins results are arrays of EntryDto, each carrying its own db summary.
const keePassRpcEntries = findLoginsKeePassRpc as unknown as EntryDto[];
const keeVaultEntries = findLoginsKeeVault as unknown as EntryDto[];

function readV1(dtos: EntryDto[], index: number) {
    const db = DatabaseSummary.fromKPRPCDatabaseSummaryDTO(
        dtos[index].db as unknown as DatabaseSummaryDto
    );
    return Entry.fromKPRPCEntryDTO(dtos[index], db);
}

describe("Entry.fromKPRPCEntryDTO (KeePassRPC v1 FindLogins)", () => {
    it("maps uRLs, title, uniqueID, matchAccuracy and parent group", () => {
        const entry = readV1(keePassRpcEntries, 0);
        expect(entry.URLs).toEqual(["https://login.example.com/"]);
        expect(entry.title).toBe("Example login");
        expect(entry.uuid).toBe("djEtZW50cnktMDAx");
        expect(entry.matchAccuracy).toBe(40);
        expect(entry.parentGroup.title).toBe("Personal");
        expect(entry.database.name).toBe("Personal");
    });

    it("sorts the username first, the password second and the rest after", () => {
        const entry = readV1(keePassRpcEntries, 0);
        expect(entry.fields.map(f => f.value)).toEqual(["alice", "correct horse", "9999"]);
        expect(Entry.getUsernameField(entry).value).toBe("alice");
        expect(Entry.getPasswordField(entry).value).toBe("correct horse");
    });

    it("T1.13: v1 entries from both servers have no expiryTime", () => {
        for (const dtos of [keePassRpcEntries, keeVaultEntries]) {
            for (let i = 0; i < dtos.length; i++) {
                expect(readV1(dtos, i).expiryTime).toBeUndefined();
            }
        }
    });

    it("maps the four legacy automation flags directly", () => {
        const entry = readV1(keePassRpcEntries, 1);
        expect(entry.alwaysAutoFill).toBe(true);
        expect(entry.alwaysAutoSubmit).toBe(false);
        expect(entry.neverAutoFill).toBe(false);
        expect(entry.neverAutoSubmit).toBe(true);
    });

    it("maps the legacy 'KeePass username' and 'KeePass password' names to canonical names", () => {
        const entry = readV1(keePassRpcEntries, 0);
        expect(entry.fields[0].name).toBe("Username");
        expect(entry.fields[1].name).toBe("Password");
        expect(entry.fields[2].name).toBe("PIN");
    });
});

describe("Entry.fromKPRPCEntryDTO (Kee Vault v1 event session)", () => {
    it("maps the vault entry's fields, urls and parent group", () => {
        const entry = readV1(keeVaultEntries, 0);
        expect(entry.title).toBe("Vault login");
        expect(entry.URLs).toEqual(["https://login.example.com/"]);
        expect(entry.parentGroup.title).toBe("Web");
        expect(Entry.getUsernameField(entry).value).toBe("erin@example.com");
        expect(Entry.getPasswordField(entry).value).toBe("v4ult-pass");
    });

    it("resolves the display label through $STR (stubbed chrome.i18n in vitest.setup.js)", () => {
        // With the stub, $STR returns its key, so the label is the message key itself.
        const entry = readV1(keeVaultEntries, 0);
        expect(Field.getDisplayName(entry.fields[0])).toBe("username");
        expect(Field.getDisplayName(entry.fields[1])).toBe("password");
    });

    it("writes the legacy display names back out on a v1 save", () => {
        const dto = Entry.toKPRPCEntryDTO(readV1(keeVaultEntries, 0));
        expect(dto.formFieldList[0].displayName).toBe("KeePass username");
        expect(dto.formFieldList[1].displayName).toBe("KeePass password");
    });

    it("round-trips a KeePassRPC v1 entry with the same displayNames as the fixture", () => {
        const dto = Entry.toKPRPCEntryDTO(readV1(keePassRpcEntries, 0));
        expect(dto.formFieldList.map(f => f.displayName)).toEqual(
            keePassRpcEntries[0].formFieldList.map(f => f.displayName)
        );
    });

    it("writes v1 field types from the locator types", () => {
        const dto = Entry.toKPRPCEntryDTO(readV1(keeVaultEntries, 0));
        expect(dto.formFieldList[0].type).toBe("FFTusername");
        expect(dto.formFieldList[1].type).toBe("FFTpassword");
    });

    it("the legacy names round-trip: canonical on read, legacy again on the v1 write", () => {
        const entry = readV1(keeVaultEntries, 0);
        expect(entry.fields.map(f => f.name).slice(0, 2)).toEqual(["Username", "Password"]);
        const dto = Entry.toKPRPCEntryDTO(entry);
        expect(dto.formFieldList.map(f => f.displayName)).toEqual(
            keeVaultEntries[0].formFieldList.map(f => f.displayName)
        );
    });
});
