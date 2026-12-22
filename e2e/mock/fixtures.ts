import { generateKeyPairSync, randomBytes } from "crypto";
import {
    MockDatabase,
    MockEntry,
    MockField,
    WireBehaviour,
    customMatcher,
    defaultLoginFields
} from "./vaultModel";
import { LOGIN_ORIGIN, NETWORK_AUTH_REALM } from "./loginSite";

// Canned vault contents for the scenarios. Values are obviously fake. Icon strings are
// placeholders, not images. The tests only check that they arrive in the extension's state.
//
// Naming:
//  - "Personal login" matches https://login.example.com/ and is the entry the autofill tests use.
//    Only one entry may match the login page, because Kee does not autofill multiple matches
//    unless the user opted in.
//  - "Work login" and "News site" use other hosts, so they are found by popup search only.

export const PERSONAL_EXPIRY = "2026-12-31T23:59:59Z";

export const PERSONAL_DB_ICON = "PERSONAL-DB-ICON";
export const PERSONAL_CUSTOM_ICON = "PERSONAL-CUSTOM-AB12";
export const NEWS_INLINE_ICON = "NEWS-INLINE-ICON";
export const WORK_CUSTOM_ICON = "WORK-CUSTOM-CD34";
export const KEE_VAULT_DB_ICON = "KEEVAULT-DB-ICON";
export const KEE_VAULT_ENTRY_ICON = "KEEVAULT-ENTRY-ICON";
export const STANDARD_ICON_5 = "STANDARD-ICON-5";

// Stored placeholders (KeePass {REF:...} references) and what they resolve to.
export const PLACEHOLDER_USERNAME = "{REF:U@I:4F2A7C10B9E14D2B8E5A3C6D7F801234}";
export const PLACEHOLDER_RECOVERY = "{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}";
export const RECOVERY_RESOLVED = "hunter2";

export function defaultVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            icon: PERSONAL_DB_ICON,
            customIcons: [{ refId: "AB12", base64: PERSONAL_CUSTOM_ICON }],
            entries: [
                {
                    uniqueID: "ZW50cnktcGVyc29uYWwtMDAx",
                    title: "Personal login",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    expiryTime: PERSONAL_EXPIRY,
                    iconRefId: "AB12",
                    fields: defaultLoginFields("alice", "personal-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "ZW50cnktbmV3cy0wMDE=",
                    title: "News site",
                    urls: ["https://news.example.org/"],
                    behaviour: "Default",
                    iconBase64: NEWS_INLINE_ICON,
                    fields: defaultLoginFields("news-reader", "news-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        },
        {
            name: "Work",
            fileName: "work.kdbx",
            active: false,
            customIcons: [{ refId: "CD34", base64: WORK_CUSTOM_ICON }],
            entries: [
                {
                    uniqueID: "ZW50cnktd29yay0wMDE=",
                    title: "Work login",
                    urls: ["https://work.example.com/"],
                    behaviour: "Default",
                    fields: defaultLoginFields("bob", "work-pass"),
                    dbFileName: "work.kdbx"
                }
            ]
        }
    ];
}

export const TWO_MATCH_FIRST_TITLE = "Personal login";
export const TWO_MATCH_SECOND_TITLE = "Second login";

// Two entries that match the login page, so the user has to choose (Kee does not autofill when
// several entries match). The first is Personal login (alice), the second Second login (carol).
export function twoMatchVault(): MockDatabase[] {
    const db = defaultVault().slice(0, 1);
    db[0].entries = [
        db[0].entries[0],
        {
            uniqueID: "ZW50cnktc2Vjb25kLTAwMQ==",
            title: TWO_MATCH_SECOND_TITLE,
            urls: ["https://login.example.com/"],
            behaviour: "Default",
            fields: defaultLoginFields("carol", "second-pass"),
            dbFileName: "personal.kdbx"
        }
    ];
    return db;
}

// The two entries of twoMatchVault, but the server rates the second one as the better match, so Kee
// lists it first. Its position in Kee's sorted list (0) then differs from its position in the
// list the page fills from (1), which is what a menu item must name.
export function reorderedTwoMatchVault(): MockDatabase[] {
    const db = twoMatchVault();
    db[0].entries[1] = { ...db[0].entries[1], matchAccuracy: 100 };
    return db;
}

// A single database with one entry for the login page, with the given automation behaviour.
// Used by the behaviour matrix, where each case needs exactly one matching entry.
export function loginVault(behaviour: WireBehaviour, expiryTime?: string): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: "ZW50cnktYmVoYXZpb3VyLTAwMQ==",
                    title: "Behaviour login",
                    urls: ["https://login.example.com/"],
                    behaviour,
                    expiryTime,
                    fields: defaultLoginFields("alice", "personal-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// What a Kee Vault (event session, v1 only) account looks like: one database with no file name,
// legacy display names and no icon references. The fields carry the legacy locators (id and name),
// which the v1 API reports and which the autofill tests use.
export function keeVaultVault(): MockDatabase[] {
    return [
        {
            name: "Kee Vault",
            fileName: "kee-vault-main",
            active: true,
            icon: KEE_VAULT_DB_ICON,
            customIcons: [],
            entries: [
                {
                    uniqueID: "a2VldmF1bHQtZW50cnktMDAx",
                    title: "Vault login",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    iconBase64: KEE_VAULT_ENTRY_ICON,
                    fields: defaultLoginFields("erin@example.com", "v4ult-pass", {
                        username: customMatcher(["username"], ["user"], ["text"]),
                        password: customMatcher(["password"], ["pass"], ["password"])
                    }),
                    dbFileName: "kee-vault-main"
                }
            ]
        }
    ];
}

// The stored state of an entry that was written by an earlier save (the update scenarios start
// from it). KeePass's UserName is a placeholder, and a "." field holds a placeholder on page 2 with
// placeholder handling and a rich matcher config. This is the shape read back from R2, see
// src/tests/dto/fixtures/findEntries-v2.json ("Placeholder and page 2 field").
export const RICH_ENTRY_UUID = "cmljaC1lbnRyeS0wMDE=";

export function richPersonalEntry(): MockEntry {
    const fields: MockField[] = defaultLoginFields("alice", "personal-pass");
    // KeePass UserName is a placeholder: the stored text differs from what the server resolves.
    fields[0].storedValue = PLACEHOLDER_USERNAME;
    fields.push({
        uuid: "cmVjb3ZlcnktZmllbGQtMDA3",
        name: "Recovery code",
        valuePath: ".",
        type: "Password",
        storedValue: PLACEHOLDER_RECOVERY,
        resolvedValue: RECOVERY_RESOLVED,
        page: 2,
        placeholderHandling: "Enabled",
        matcherConfigs: [
            {
                matcherType: "Custom",
                customMatcher: {
                    matchLogic: "All",
                    ids: ["recovery-code", "recovery"],
                    names: ["recovery"],
                    types: ["password"],
                    queries: [],
                    labels: ["Recovery code"],
                    autocompleteValues: []
                },
                weight: 5,
                actionOnMatch: "WeightedMatch"
            }
        ]
    });
    return {
        uniqueID: RICH_ENTRY_UUID,
        title: "Personal login",
        urls: ["https://login.example.com/"],
        behaviour: "Default",
        iconRefId: "AB12",
        fields,
        dbFileName: "personal.kdbx"
    };
}

// Breach warnings (passwordLeaked / passwordLeakCount on v2 entries). Every title contains "login" so
// one popup search finds all five. Each entry's URL is on its own host, so the login page only matches
// "Personal login" (see defaultVault). Values are invented.
export function breachVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: "YnJlYWNoZWQtbG9naW4tMDAx",
                    title: "Breached login",
                    urls: ["https://breached.example.net/"],
                    behaviour: "Default",
                    passwordLeaked: true,
                    passwordLeakCount: 1234,
                    fields: defaultLoginFields("breached-user", "breached-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "YnJlYWNoZWQtbG9naW4tMDAy",
                    title: "Breached once login",
                    urls: ["https://once.example.net/"],
                    behaviour: "Default",
                    passwordLeaked: true,
                    passwordLeakCount: 1,
                    fields: defaultLoginFields("once-user", "once-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "YnJlYWNoZWQtbG9naW4tMDAz",
                    title: "Breached without count login",
                    urls: ["https://no-count.example.net/"],
                    behaviour: "Default",
                    passwordLeaked: true,
                    fields: defaultLoginFields("nocount-user", "nocount-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "c2VjdXJlLWxvZ2luLTAwMQ==",
                    title: "Secure login",
                    urls: ["https://secure.example.net/"],
                    behaviour: "Default",
                    passwordLeaked: false,
                    fields: defaultLoginFields("secure-user", "secure-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "dW5rbm93bi1sb2dpbi0wMDE=",
                    title: "Unknown login",
                    urls: ["https://unknown.example.net/"],
                    behaviour: "Default",
                    fields: defaultLoginFields("unknown-user", "unknown-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// C5: the default vault plus a passkey-only entry for the login page. Kee must not fill it, and it
// must still be listed in popup search with a Passkey chip. Its password is empty, as a passkey-only
// entry has none. "Personal login" is still the only entry that can be filled.
export function vaultWithPasskeyOnly(): MockDatabase[] {
    const vault = defaultVault();
    vault[0].entries.push({
        uniqueID: "ZW50cnktcGFzc2tleS0wMDE=",
        title: "Passkey login",
        urls: ["https://login.example.com/"],
        behaviour: "Default",
        authenticationMethods: ["passkey"],
        fields: defaultLoginFields("passkey-user", ""),
        dbFileName: "personal.kdbx"
    });
    return vault;
}

// The rich vault, with the icon reference of "Personal login" set to one the database does not have.
// The rich vault whose personal entry also has a passkey, so an update must send both methods back.
export function richVaultWithPasskey(): MockDatabase[] {
    const vault = richVault();
    vault[0].entries[0].authenticationMethods = ["password", "passkey"];
    return vault;
}

export function richVaultWithMissingIcon(): MockDatabase[] {
    const vault = richVault();
    vault[0].entries[0].iconRefId = MISSING_ICON_REF;
    return vault;
}

// The default vault with "Personal login" replaced by the rich entry above.
export function richVault(): MockDatabase[] {
    const vault = defaultVault();
    vault[0].entries[0] = richPersonalEntry();
    return vault;
}

// The default vault without the entry for the login page, so a save from that page creates a new
// entry (with no existing entry for the domain).
export function vaultWithoutLoginEntry(): MockDatabase[] {
    const vault = defaultVault();
    vault[0].entries = vault[0].entries.filter(e => e.title !== "Personal login");
    return vault;
}

// The Kee Vault vault with its one entry moved to another site, so a save from the login page
// creates a new entry.
export function keeVaultVaultElsewhere(): MockDatabase[] {
    const vault = keeVaultVault();
    vault[0].entries[0].urls = ["https://vault.example.net/"];
    return vault;
}

export const WORK_COPY_UUID = "d29ya2NvcHktZW50cnk=";

// The rich personal vault plus an entry in the second database for the same login page, so the
// update scenario can change an entry from the second database.
export function richVaultWithWorkCopy(): MockDatabase[] {
    const vault = richVault();
    vault[1].entries.push({
        uniqueID: WORK_COPY_UUID,
        title: "Work login copy",
        urls: ["https://login.example.com/"],
        behaviour: "Default",
        fields: defaultLoginFields("bob", "work-pass"),
        dbFileName: "work.kdbx"
    });
    return vault;
}

// Icon scenarios (DTOV2_REMAINING_WORK.md T2.3). Three entries in the Personal database, each with a
// different icon reference, so each scenario can check one resolution path:
//  - "Late icon login" refers to a custom icon that is added to the database after the popup's
//    database list was read, so the first use of it misses the cache (one AllIcons call).
//  - "Missing icon login" refers to a custom icon that does not exist in the database (never resolves).
//  - "Standard icon login" uses the standard icon with index 5 from the database's collection.
export const LATE_ICON_REF = "EF56";
export const LATE_ICON = "LATE-ICON-EF56";
export const MISSING_ICON_REF = "NOPE";
export const STANDARD_ICON_INDEX = "5";

export function iconVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            icon: PERSONAL_DB_ICON,
            customIcons: [{ refId: "AB12", base64: PERSONAL_CUSTOM_ICON }],
            standardIcons: { [STANDARD_ICON_INDEX]: STANDARD_ICON_5 },
            entries: [
                {
                    uniqueID: "bGF0ZS1pY29uLWVudHJ5",
                    title: "Late icon login",
                    urls: ["https://late.example.net/"],
                    behaviour: "Default",
                    iconRefId: LATE_ICON_REF,
                    fields: defaultLoginFields("late-user", "late-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "bWlzc2luZy1pY29uLWVudHJ5",
                    title: "Missing icon login",
                    urls: ["https://missing.example.net/"],
                    behaviour: "Default",
                    iconRefId: MISSING_ICON_REF,
                    fields: defaultLoginFields("missing-user", "missing-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: "c3RhbmRhcmQtaWNvbi1lbnRyeQ==",
                    title: "Standard icon login",
                    urls: ["https://standard.example.net/"],
                    behaviour: "Default",
                    iconIndex: STANDARD_ICON_INDEX,
                    fields: defaultLoginFields("std-user", "std-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// An ISO 8601 UTC time (yyyy-MM-ddTHH:mm:ssZ) on the given day relative to today's UTC date, at noon.
// Relative dates keep the scenarios true on any day the suite runs. Noon makes the UTC day count
// exact: "days from today" is the same whatever time of day the run happens.
export function isoDaysFromToday(days: number): string {
    const now = new Date();
    const noon = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, 12);
    return new Date(noon).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// The default vault with expiry set: "Personal login" expired three days ago, and "Work login"
// expires in two days (inside the default reminder window of seven days).
export function expiryVault(): MockDatabase[] {
    const vault = defaultVault();
    const personal = vault[0].entries.find(e => e.title === "Personal login");
    const work = vault[1].entries.find(e => e.title === "Work login");
    if (!personal || !work) throw new Error("defaultVault has changed: expiry fixtures need updating");
    personal.expiryTime = isoDaysFromToday(-3);
    work.expiryTime = isoDaysFromToday(2);
    return vault;
}

// Two accounts for the same site, with the same match accuracy (same URL, default heuristics), so
// that neither entry wins on relevance. The multi-step sign-in scenarios pick between them.
export const TWO_ACCOUNT_ALICE_UUID = "ZW50cnktYWxpY2UtMDAx";
export const TWO_ACCOUNT_BOB_UUID = "ZW50cnktYm9iLTAwMQ==";

export function twoAccountVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: TWO_ACCOUNT_ALICE_UUID,
                    title: "Alice",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    fields: defaultLoginFields("alice", "alice-pass"),
                    dbFileName: "personal.kdbx"
                },
                {
                    uniqueID: TWO_ACCOUNT_BOB_UUID,
                    title: "Bob",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    fields: defaultLoginFields("bob", "bob-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

export const BANK_UUID = "YmFuay1lbnRyeS0wMDE=";
export const RETRY_UUID = "cmV0cnktZW50cnktMDAx";

// A text field that a bank step asks for, matched by its id (a "." field, as a user or the
// KeePass dialog would store one). The step is the page the field is on (see DTO v2 `page`).
function bankTextField(name: string, id: string, value: string, page: number): MockField {
    return {
        name,
        valuePath: ".",
        type: "Text",
        storedValue: value,
        resolvedValue: value,
        page,
        placeholderHandling: null,
        matcherConfigs: [{ matcherType: "Custom", customMatcher: customMatcher([id], [id], ["text"]) }]
    };
}

// A three-step sign-in for login.example.com: customer number on step 1, memorable word on step 2
// and the password on step 3. No other entry matches the login site, so each step's fill is this
// entry's alone.
export function threeStepVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: BANK_UUID,
                    title: "Bank",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    fields: [
                        bankTextField("Customer number", "customer", "12345678", 1),
                        bankTextField("Memorable word", "memorable", "plum", 2),
                        {
                            name: null,
                            valuePath: "Password",
                            type: "Password",
                            storedValue: "bank-pass",
                            resolvedValue: "bank-pass",
                            page: 3,
                            placeholderHandling: null,
                            matcherConfigs: [{ matcherType: "PasswordDefaultHeuristic" }]
                        }
                    ],
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// One entry for login.example.com whose password the retry site rejects.
export function retryVault(): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: [
                {
                    uniqueID: RETRY_UUID,
                    title: "Retry login",
                    urls: ["https://login.example.com/"],
                    behaviour: "Default",
                    fields: defaultLoginFields("alice", "wrong-pass"),
                    dbFileName: "personal.kdbx"
                }
            ]
        }
    ];
}

// Logins for the network (HTTP) auth scenarios: one entry per credential, for the login site, with
// the realm its auth page asks for. An empty list is a database with no login for the site.
export function httpAuthVault(entries: Array<{ title: string; username: string; password: string }>): MockDatabase[] {
    return [
        {
            name: "Personal",
            fileName: "personal.kdbx",
            active: true,
            customIcons: [],
            entries: entries.map((entry, i) => ({
                uniqueID: Buffer.from(`http-auth-entry-${i + 1}`).toString("base64"),
                title: entry.title,
                urls: [LOGIN_ORIGIN],
                behaviour: "Default",
                httpRealm: NETWORK_AUTH_REALM,
                fields: defaultLoginFields(entry.username, entry.password),
                dbFileName: "personal.kdbx"
            }))
        }
    ];
}

// The rich vault whose personal entry holds a stored passkey for localhost (F5): the password stays, and the
// passkey can be removed from it. The key is generated here and never leaves the mock except as signatures.
export function vaultWithStoredPasskey(): MockDatabase[] {
    const vault = richVaultWithPasskey();
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    vault[0].entries[0].passkey = {
        credentialId: randomBytes(32),
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        rpId: "localhost",
        userHandle: randomBytes(16),
        userName: "alice@example.test",
        createdAt: "2026-01-01T00:00:00Z"
    };
    return vault;
}

// The passkey scenarios' empty database, with a recycle bin group (F5: a passkey-only entry can be moved there).
export function passkeyVaultWithRecycleBin(): MockDatabase[] {
    const [db] = passkeyVault();
    db.groups = [{ uniqueID: "cmVjeWNsZS1iaW4=", title: "Recycle Bin", recycleBin: true }];
    return [db];
}

// The F4 scenarios: one login entry for the origin of the test's sign-in page, with a password and no passkey.
export const UPGRADE_ENTRY_TITLE = "Upgrade test login";
export const UPGRADE_USER_NAME = "alice@example.test";
export const UPGRADE_PASSWORD = "upgrade-pass-1";
export function upgradeVault(origin: string): MockDatabase[] {
    const [db] = passkeyVault();
    db.entries = [
        {
            uniqueID: "dXBncmFkZS1lbnRyeS0wMDE=",
            title: UPGRADE_ENTRY_TITLE,
            urls: [`${origin}/`],
            behaviour: "Default",
            fields: defaultLoginFields(UPGRADE_USER_NAME, UPGRADE_PASSWORD),
            dbFileName: "personal.kdbx"
        }
    ];
    return [db];
}

// One empty database for the passkey scenarios. The passkeys the tests create are its only entries,
// and a single database means the create dialog has no choice to make.
export function passkeyVault(): MockDatabase[] {
    return [{ name: "Personal", fileName: "personal.kdbx", active: true, customIcons: [], entries: [] }];
}
