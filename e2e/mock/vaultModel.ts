// The databases the mock KeePassRPC/Kee Vault server holds, and the builders that turn them into
// the wire shapes for the v1 (legacy) and v2 (DTO v2, R2) APIs.
//
// The model stores what a server keeps, not what the client sent: every field has a stored value
// (a placeholder such as {REF:...} for KeePass's own UserName and Password), a resolved value (the
// text the server returns as resolvedValue), a page, placeholder handling and matcher configs. The
// wire shapes follow the rules in DTOV2_REMAINING_WORK.md section 1.3 (writes) and 1.4 (reads), and
// the fixtures in src/tests/dto/fixtures. Keep them in step with src/common/model/KPRPCDTOs.ts.

export type WireBehaviour =
    | "Default"
    | "NeverAutoFillNeverAutoSubmit"
    | "NeverAutoSubmit"
    | "AlwaysAutoFillAlwaysAutoSubmit"
    | "AlwaysAutoFill"
    | "AlwaysAutoFillNeverAutoSubmit";

// Enum members travel as their names (Jayrock). These are the names the server accepts.
export const BEHAVIOUR_NAMES: readonly WireBehaviour[] = [
    "Default",
    "NeverAutoFillNeverAutoSubmit",
    "NeverAutoSubmit",
    "AlwaysAutoFillAlwaysAutoSubmit",
    "AlwaysAutoFill",
    "AlwaysAutoFillNeverAutoSubmit"
];
export const FIELD_TYPE_NAMES = ["Text", "Password", "Existing", "Toggle", "Otp", "SomeChars"] as const;
export const PLACEHOLDER_HANDLING_NAMES = ["Default", "Enabled", "Disabled"] as const;
export const VALUE_PATH_NAMES = ["UserName", "Password", "."] as const;
export const MATCHER_TYPE_NAMES = ["Custom", "UsernameDefaultHeuristic", "PasswordDefaultHeuristic"] as const;
export const MATCH_ACTION_NAMES = ["TotalMatch", "TotalBlock", "WeightedMatch", "WeightedBlock"] as const;
export const MATCHER_LOGIC_NAMES = ["Client", "All", "Any"] as const;

export type WireFieldType = (typeof FIELD_TYPE_NAMES)[number];
export type WireValuePath = (typeof VALUE_PATH_NAMES)[number];

// Mirrors FieldMatcher in KeePassRPC (Models/Shared/FieldMatcher.cs). matchLogic lives here, while
// weight and actionOnMatch belong to the matcher config.
export interface MockCustomMatcher {
    matchLogic?: string;
    ids: string[];
    names: string[];
    types: string[];
    queries: string[];
    labels: string[];
    autocompleteValues: string[];
    minLength?: number;
    maxLength?: number;
}

// Mirrors FieldMatcherConfig. An absent matcherType (null on the server) means Custom: the server
// treats null as Custom (FindPrimaryCustom in Models/Shared/FieldMatcherConfig.cs).
export interface MockMatcher {
    matcherType?: string;
    customMatcher?: MockCustomMatcher;
    weight?: number;
    actionOnMatch?: string;
}

export interface MockField {
    // Undefined when the entry came from a v1 store: the server then makes a new UUID on every read
    // (DTOV2.cs converts the entry), so nothing may rely on it. Writes always store one.
    uuid?: string;
    // null for KeePass's own UserName and Password (R2 stores what the client sends, so P2 sends null).
    name: string | null;
    valuePath: WireValuePath;
    type: WireFieldType;
    // The stored value. For UserName/Password this is the KeePass string and may be a placeholder.
    // For "." fields it is the raw configuration value.
    storedValue: string;
    // What the server returns as resolvedValue (the placeholder resolved, or the raw value).
    resolvedValue: string;
    page: number;
    placeholderHandling: string | null;
    matcherConfigs: MockMatcher[];
}

export interface MockEntry {
    uniqueID: string;
    title: string;
    urls: string[];
    behaviour: WireBehaviour;
    // ISO 8601 UTC. Omitted from the wire when undefined (the entry does not expire).
    expiryTime?: string;
    // Breach status recorded by a KeePass plugin (HIBP Offline Check). Omitted from the v2 wire when
    // undefined, and never sent on v1 (the v1 API has no such member). Output only.
    passwordLeaked?: boolean;
    passwordLeakCount?: number;
    // Icon. A custom icon is a refId into the database's collection, a standard icon is an index,
    // and inline base64 is only used by fixtures. With none of them the entry has the default icon.
    iconRefId?: string;
    iconIndex?: string;
    iconBase64?: string;
    authenticationMethods?: string[];
    // How well the server says the entry matches the requested URL. Kee sorts matches by a
    // relevance score that starts from this. Defaults to 50.
    matchAccuracy?: number;
    // The HTTP realm of an HTTP auth login (v2 `realm`, v1 `hTTPRealm`). Empty when undefined.
    httpRealm?: string;
    // A stored passkey (the KPEX_PASSKEY* strings of KeePassRPC). Never part of any wire DTO.
    passkey?: StoredPasskey;
    // The group the entry is in (a MockGroup uniqueID). Undefined: the root group.
    groupUuid?: string;
    // KeePass tags. A passkey create adds "Passkey" (passkeys-protocol.md, Storage format).
    tags?: string[];
    // KeePass history: a backup of the entry as it was before a passkey create changed it.
    history?: Omit<MockEntry, "history">[];
    fields: MockField[];
    dbFileName: string;
}

// A group of a mock database. Groups nest through parentUuid; undefined means a group directly under
// the root. The recycle bin is a group too: its entries and sub-groups cannot take a new passkey.
export interface MockGroup {
    uniqueID: string;
    title: string;
    parentUuid?: string;
    recycleBin?: boolean;
}

// What KeePassRPC keeps for a passkey (passkeyModel.ts reads and writes it). The key is kept as PEM,
// as it is in KeePass; it never leaves the mock except as signatures.
export interface StoredPasskey {
    credentialId: Buffer;
    privateKeyPem: string;
    rpId: string;
    userHandle: Buffer;
    userName: string;
    createdAt: string;
    // Set by a SignalPasskeys unknownCredential (or an allAcceptedCredentials that leaves it out): the passkey is
    // hidden from FindPasskeys and refused by GetPasskeyAssertion, but it still counts as excluded on create.
    unknownToSite?: boolean;
}

export interface MockCustomIcon {
    refId: string;
    base64: string;
}

export interface MockDatabase {
    name: string;
    fileName: string;
    active: boolean;
    // Base64 database icon.
    icon?: string;
    customIcons: MockCustomIcon[];
    // Standard icon collection, keyed by index. Only the indexes a scenario uses need entries.
    standardIcons?: Record<string, string>;
    // False makes AllIcons answer null, as for a database that is no longer open.
    iconCollectionOpen?: boolean;
    // The groups under the root. Entries with no groupUuid are in the root group.
    groups?: MockGroup[];
    entries: MockEntry[];
}

export const PLACEHOLDER_PATTERN = /^\{REF:[^}]*\}$/;
const DEFAULT_ICON_INDEX = "0";
const ROOT_UUID_PREFIX = "root-";

function rootGroupId(db: MockDatabase): string {
    return ROOT_UUID_PREFIX + db.fileName;
}

// The group with this uuid, or undefined for the root (and for an unknown uuid).
export function findGroup(db: MockDatabase, uuid: string | undefined): MockGroup | undefined {
    if (uuid === undefined) return undefined;
    return (db.groups ?? []).find(g => g.uniqueID === uuid);
}

// True when the group is the recycle bin or inside it. The root and unknown groups are not.
export function isInRecycleBin(db: MockDatabase, uuid: string | undefined): boolean {
    const seen = new Set<string>();
    let current = findGroup(db, uuid);
    while (current && !seen.has(current.uniqueID)) {
        if (current.recycleBin) return true;
        seen.add(current.uniqueID);
        current = findGroup(db, current.parentUuid);
    }
    return false;
}

// The group a new entry goes into for a requested parent. An unknown group, the root (null or undefined)
// and a group in the recycle bin all mean the root, which is undefined here.
export function usableParentGroup(db: MockDatabase, uuid: unknown): string | undefined {
    if (typeof uuid !== "string") return undefined;
    const group = findGroup(db, uuid);
    if (!group || isInRecycleBin(db, uuid)) return undefined;
    return group.uniqueID;
}

// The group tree the DTO builders send: the root, then the groups under it. The recycle bin is not sent,
// so Kee does not offer it.
interface GroupNode {
    title: string;
    uniqueID: string;
    path: string;
    entries: MockEntry[];
    children: GroupNode[];
}

function entriesIn(db: MockDatabase, groupUuid: string | undefined): MockEntry[] {
    return db.entries.filter(e => e.groupUuid === groupUuid);
}

function nodesUnder(db: MockDatabase, parent: string | undefined, parentPath: string): GroupNode[] {
    return (db.groups ?? [])
        .filter(g => !g.recycleBin && g.parentUuid === parent)
        .map(g => {
            const path = `${parentPath} / ${g.title}`;
            return { title: g.title, uniqueID: g.uniqueID, path, entries: entriesIn(db, g.uniqueID), children: nodesUnder(db, g.uniqueID, path) };
        });
}

function rootNode(db: MockDatabase): GroupNode {
    return {
        title: db.name,
        uniqueID: rootGroupId(db),
        path: db.name,
        entries: entriesIn(db, undefined),
        children: nodesUnder(db, undefined, db.name)
    };
}

// The group an entry is in, as a parent reference (the root when it is in no group).
function parentOf(db: MockDatabase, entry: MockEntry): { title: string; uniqueID: string; path: string } {
    const group = findGroup(db, entry.groupUuid);
    if (!group) return { title: db.name, uniqueID: rootGroupId(db), path: db.name };
    const titles = [group.title];
    let parent = findGroup(db, group.parentUuid);
    while (parent) {
        titles.unshift(parent.title);
        parent = findGroup(db, parent.parentUuid);
    }
    return { title: group.title, uniqueID: group.uniqueID, path: [db.name, ...titles].join(" / ") };
}

// ---------- building entries (fixtures and tests) ----------

// The default KeePass UserName and Password fields, as a v2 write from Kee would store them. The
// matchers use the default heuristics (no ids), so a scenario gives explicit matchers where it needs
// them. `resolvedValue` is the text, `storedValue` defaults to the same text (no placeholder).
export function defaultLoginFields(
    username: string,
    password: string,
    matchers?: { username?: MockCustomMatcher; password?: MockCustomMatcher }
): MockField[] {
    return [
        {
            name: null,
            valuePath: "UserName",
            type: "Text",
            storedValue: username,
            resolvedValue: username,
            page: 1,
            placeholderHandling: null,
            matcherConfigs: [
                matchers?.username
                    ? { matcherType: "Custom", customMatcher: matchers.username }
                    : { matcherType: "UsernameDefaultHeuristic" }
            ]
        },
        {
            name: null,
            valuePath: "Password",
            type: "Password",
            storedValue: password,
            resolvedValue: password,
            page: 1,
            placeholderHandling: null,
            matcherConfigs: [
                matchers?.password
                    ? { matcherType: "Custom", customMatcher: matchers.password }
                    : { matcherType: "PasswordDefaultHeuristic" }
            ]
        }
    ];
}

// A matcher for a field identified by id and name (the v1 locators of the legacy server).
export function customMatcher(ids: string[], names: string[], types: string[]): MockCustomMatcher {
    return { ids, names, types, queries: [], labels: [], autocompleteValues: [] };
}

export function fieldOf(entry: MockEntry, valuePath: WireValuePath): MockField | undefined {
    return entry.fields.find(f => f.valuePath === valuePath);
}

export function resolvedOf(entry: MockEntry, valuePath: WireValuePath): string {
    return fieldOf(entry, valuePath)?.resolvedValue ?? "";
}

// ---------- wire shapes: reads ----------

// Matcher data as the server sends it: null members are omitted (Jayrock).
function matcherToWire(m: MockMatcher): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (m.matcherType !== undefined) out.matcherType = m.matcherType;
    if (m.customMatcher) out.customMatcher = { ...m.customMatcher };
    if (m.weight !== undefined) out.weight = m.weight;
    if (m.actionOnMatch !== undefined) out.actionOnMatch = m.actionOnMatch;
    return out;
}

// Fields whose resolved value is empty are not sent (DTOV2.cs:76). KeePass-property fields carry
// no `value`, only `resolvedValue`. "." fields carry both the raw value and the resolved value.
// Fields without a stored UUID get a new one on every read, as the server does for v1 stores.
function fieldToWire(f: MockField): Record<string, unknown> | null {
    if (f.resolvedValue === "") return null;
    const out: Record<string, unknown> = {
        uuid: f.uuid ?? newUuidBase64(),
        valuePath: f.valuePath,
        resolvedValue: f.resolvedValue,
        page: f.page,
        type: f.type,
        matcherConfigs: f.matcherConfigs.map(matcherToWire)
    };
    if (f.name !== null) out.name = f.name;
    if (f.valuePath === ".") out.value = f.storedValue;
    if (f.placeholderHandling !== null) out.placeholderHandling = f.placeholderHandling;
    return out;
}

function iconToWire(entry: MockEntry): Record<string, string> {
    if (entry.iconRefId) return { refId: entry.iconRefId };
    if (entry.iconBase64) return { base64: entry.iconBase64 };
    return { index: entry.iconIndex ?? DEFAULT_ICON_INDEX };
}

function customIconBase64(db: MockDatabase, refId: string | undefined): string {
    if (!refId) return "";
    const found = db.customIcons.find(i => i.refId === refId);
    return found ? found.base64 : "";
}

// Icon as the v1 API sends it: always base64.
function iconBase64ForV1(entry: MockEntry, db: MockDatabase): string {
    if (entry.iconBase64) return entry.iconBase64;
    if (entry.iconRefId) return customIconBase64(db, entry.iconRefId);
    if (entry.iconIndex) return db.standardIcons?.[entry.iconIndex] ?? "";
    return "";
}

// ---------- v1 (legacy KeePassRPC and Kee Vault) ----------

// Legacy display names and field types. Kee maps the legacy names to its canonical names on read.
const LEGACY_USERNAME = "KeePass username";
const LEGACY_PASSWORD = "KeePass password";

function v1FieldType(f: MockField): string {
    if (f.valuePath === "UserName") return "FFTusername";
    if (f.valuePath === "Password") return "FFTpassword";
    switch (f.type) {
        case "Password":
            return "FFTpassword";
        case "Toggle":
            return "FFTcheckbox";
        case "Existing":
            return "FFTradio";
        default:
            return "FFTtext";
    }
}

// The v1 locator is the first matcher's id and name. A default heuristic has none, so the legacy
// server reported an empty id and name for such fields.
function v1Locator(f: MockField): { id: string; name: string } {
    const custom = f.matcherConfigs[0]?.customMatcher;
    return { id: custom?.ids?.[0] ?? "", name: custom?.names?.[0] ?? "" };
}

export function v1EntrySummary(entry: MockEntry, db: MockDatabase) {
    return {
        iconImageData: iconBase64ForV1(entry, db),
        uRLs: entry.urls,
        uniqueID: entry.uniqueID,
        title: entry.title,
        usernameValue: resolvedOf(entry, "UserName"),
        usernameName: LEGACY_USERNAME
    };
}

function v1Group(node: GroupNode, db: MockDatabase) {
    return {
        title: node.title,
        uniqueID: node.uniqueID,
        iconImageData: "",
        path: node.path,
        childLightEntries: node.entries.map(e => v1EntrySummary(e, db)),
        childGroups: node.children.map(c => v1Group(c, db))
    };
}

export function v1Database(db: MockDatabase) {
    return {
        name: db.name,
        fileName: db.fileName,
        iconImageData: db.icon ?? "",
        root: v1Group(rootNode(db), db),
        active: db.active
    };
}

// The legacy FindLogins/AddLogin/UpdateLogin entry shape.
export function v1Entry(entry: MockEntry, db: MockDatabase) {
    const flags = v1FlagsFor(entry.behaviour);
    return {
        db: v1Database(db),
        parent: { ...parentOf(db, entry), iconImageData: "" },
        iconImageData: iconBase64ForV1(entry, db),
        ...flags,
        priority: 0,
        uRLs: entry.urls,
        matchAccuracy: entry.matchAccuracy ?? 50,
        hTTPRealm: entry.httpRealm ?? "",
        uniqueID: entry.uniqueID,
        title: entry.title,
        formFieldList: entry.fields.map(f => {
            const { id, name } = v1Locator(f);
            const displayName =
                f.valuePath === "UserName"
                    ? LEGACY_USERNAME
                    : f.valuePath === "Password"
                      ? LEGACY_PASSWORD
                      : (f.name ?? "");
            return {
                displayName,
                name,
                value: f.resolvedValue,
                id,
                type: v1FieldType(f),
                page: f.page
            };
        })
    };
}

// The four v1 flags for a behaviour (the inverse of v1BehaviourFor).
function v1FlagsFor(behaviour: WireBehaviour) {
    return {
        alwaysAutoFill: [
            "AlwaysAutoFill",
            "AlwaysAutoFillNeverAutoSubmit",
            "AlwaysAutoFillAlwaysAutoSubmit"
        ].includes(behaviour),
        alwaysAutoSubmit: behaviour === "AlwaysAutoFillAlwaysAutoSubmit",
        neverAutoFill: behaviour === "NeverAutoFillNeverAutoSubmit",
        neverAutoSubmit: [
            "NeverAutoSubmit",
            "AlwaysAutoFillNeverAutoSubmit",
            "NeverAutoFillNeverAutoSubmit"
        ].includes(behaviour)
    };
}

// The behaviour a v1 entry's flags mean (the server's own collapse, as in Entry.toKPRPCEntryDTO2).
export function v1BehaviourFor(flags: {
    alwaysAutoFill?: boolean;
    alwaysAutoSubmit?: boolean;
    neverAutoFill?: boolean;
    neverAutoSubmit?: boolean;
}): WireBehaviour {
    if (flags.neverAutoFill) return "NeverAutoFillNeverAutoSubmit";
    if (flags.alwaysAutoSubmit) return "AlwaysAutoFillAlwaysAutoSubmit";
    if (flags.alwaysAutoFill && flags.neverAutoSubmit) return "AlwaysAutoFillNeverAutoSubmit";
    if (flags.neverAutoSubmit) return "NeverAutoSubmit";
    if (flags.alwaysAutoFill) return "AlwaysAutoFill";
    return "Default";
}

// ---------- v2 (DTO v2, KeePassRPC with KPRPC_FEATURE_DTO_V2_R2) ----------

// The passkey summary of a v2 entry (F5): the site, the user name and the credential id, never the key. Only an
// entry with a stored passkey has one.
function passkeySummaryOf(entry: MockEntry): Record<string, unknown> | undefined {
    if (!entry.passkey) return undefined;
    return {
        rpId: entry.passkey.rpId,
        userName: entry.passkey.userName,
        credentialId: entry.passkey.credentialId.toString("base64url"),
        siteUnknown: false
    };
}

export function v2Light(entry: MockEntry) {
    const light: Record<string, unknown> = {
        urls: entry.urls,
        title: entry.title,
        uniqueID: entry.uniqueID,
        usernameName: "Username",
        usernameValue: resolvedOf(entry, "UserName"),
        icon: iconToWire(entry),
        authenticationMethods: entry.authenticationMethods ?? ["password"]
    };
    if (passkeySummaryOf(entry)) light.passkey = passkeySummaryOf(entry);
    if (entry.expiryTime) light.expiryTime = entry.expiryTime;
    if (entry.passwordLeaked !== undefined) light.passwordLeaked = entry.passwordLeaked;
    if (entry.passwordLeakCount !== undefined) light.passwordLeakCount = entry.passwordLeakCount;
    return light;
}

function v2Group(node: GroupNode): Record<string, unknown> {
    return {
        title: node.title,
        uniqueID: node.uniqueID,
        icon: { index: "49" },
        path: node.path,
        childLightEntries: node.entries.map(v2Light),
        childGroups: node.children.map(v2Group)
    };
}

export function v2Database(db: MockDatabase) {
    return {
        name: db.name,
        fileName: db.fileName,
        icon: null,
        active: db.active,
        root: v2Group(rootNode(db))
    };
}

// Icon collection for AllDatabasesAndIcons / AllIcons.
export function v2Icons(db: MockDatabase) {
    return {
        databaseIcon: db.icon ? { base64: db.icon } : null,
        custom: db.customIcons.map(i => ({ refId: i.refId, base64: i.base64 })),
        standard: Object.entries(db.standardIcons ?? {}).map(([index, base64]) => ({ index, base64 }))
    };
}

export function v2Entry(entry: MockEntry, db: MockDatabase) {
    const dto: Record<string, unknown> = {
        urls: entry.urls,
        realm: entry.httpRealm ?? "",
        title: entry.title,
        fields: entry.fields.map(fieldToWire).filter(f => f !== null),
        behaviour: entry.behaviour,
        uniqueID: entry.uniqueID,
        parent: { ...parentOf(db, entry), icon: { index: "49" } },
        icon: iconToWire(entry),
        db: v2Database(db),
        matchAccuracy: entry.matchAccuracy ?? 50,
        authenticationMethods: entry.authenticationMethods ?? ["password"]
    };
    if (passkeySummaryOf(entry)) dto.passkey = passkeySummaryOf(entry);
    if (entry.expiryTime) dto.expiryTime = entry.expiryTime;
    if (entry.passwordLeaked !== undefined) dto.passwordLeaked = entry.passwordLeaked;
    if (entry.passwordLeakCount !== undefined) dto.passwordLeakCount = entry.passwordLeakCount;
    return dto;
}

// Used for stored fields that were written without a UUID (new UUID per read, see fieldToWire).
function newUuidBase64(): string {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Buffer.from(bytes).toString("base64");
}

export { newUuidBase64, LEGACY_PASSWORD, LEGACY_USERNAME };
