import { fieldTypeEnumToDOMTypeEstimate } from "./Field";
import { Locator } from "./Locator";
import { SessionType } from "./SessionType";

export class PasswordProfileDto {
    name: string;
    sessionType: SessionType;
}

export class DatabaseDto {
    name: string;
    fileName?: string;
    iconImageData: string;
    root: GroupDto;
    active?: boolean;
}

export class DatabaseSummaryDto {
    name: string;
    fileName?: string;
    iconImageData: string;
    root: GroupSummaryDto;
    active?: boolean;
}

export class GroupSummaryDto {
    title: string;
    uniqueID: string;
    iconImageData: string;
    path: string;
}

export class GroupDto {
    title: string;
    uniqueID: string;
    iconImageData: string;
    path: string;
    childLightEntries: EntrySummaryDto[];
    childGroups: GroupDto[];
    //childEntries: EntryDto[] - this is only needed if we ever request GetAllDatabases(true) but Kee currently has no need for this KPRPC feature
}

export class LightGroupDto2 {
    title: string;
    uniqueID: string;
    icon: Icon;
    path: string;
}

export class DatabaseDto2 {
    name: string;
    fileName?: string;
    // Omitted by the server when KPRPC_FEATURE_ICON_REFERENCES is in use
    icon?: Icon;
    root: GroupDto2;
    active?: boolean;
}

export class DatabaseSummaryDto2 {
    name: string;
    fileName?: string;
    icon?: Icon;
    root: LightGroupDto2;
    active?: boolean;
}

export class GroupDto2 {
    title: string;
    uniqueID: string;
    icon: Icon;
    path: string;
    // Both omitted by the server when null
    childLightEntries?: LightEntryDto2[];
    childGroups?: GroupDto2[];
    //childEntries: EntryDto2[] - this is only needed if we ever request GetAllDatabases(true) but Kee currently has no need for this KPRPC feature
}


export enum PlaceholderHandling {
    Default = "Default",
    Enabled = "Enabled",
    Disabled = "Disabled"
}

export enum MatchAccuracyEnum {
    // Best = Non-URL match (i.e. we matched by UUID instead)
    // Best = Regex match (it is impossible for us to infer how
    // accurate a regex match is in comparison with other classes
    // of match so we always treat it as the best possible match
    // even if the regex itself is very loose)
    // Best = Same URL including query string

    // Close = Same URL excluding query string

    // HostnameAndPort = Same hostname and port

    // HostnameExcludingPort = Same hostname (domain + subdomains)

    // Domain = Same domain

    // None = No match (e.g. when we are being asked to return all entries)

    Best = 50,
    Close = 40,
    HostnameAndPort = 30,
    HostnameExcludingPort = 20,
    Domain = 10,
    None = 0
}


// Jayrock serialises enums as their names and can only import names, so these values must match the C# names exactly.
export enum EntryAutomationBehaviour {
    Default = "Default",
    NeverAutoFillNeverAutoSubmit = "NeverAutoFillNeverAutoSubmit",
    NeverAutoSubmit = "NeverAutoSubmit",
    AlwaysAutoFillAlwaysAutoSubmit = "AlwaysAutoFillAlwaysAutoSubmit",
    AlwaysAutoFill = "AlwaysAutoFill",
    AlwaysAutoFillNeverAutoSubmit = "AlwaysAutoFillNeverAutoSubmit"
}

export enum FieldTypeEnum { Text = "Text", Password = "Password", Existing = "Existing", Toggle = "Toggle", Otp = "Otp", SomeChars = "SomeChars" }

// For standard KeePass entries with no KPRPC-specific config, we can save storage
// space (and one day data-exchange bytes) by just recording that the client should
// use a typical locator to work out which field is the best match, because we have
// no additional information to help with this task.
// We could extend this to very common additional heuristics in future (e.g. if many
// sites and entries end up with a custom locator with Id and Name == "password").
// That would be pretty complex though so probably won't be worthwhile.
export enum FieldMatcherType {
    Custom = "Custom",
    UsernameDefaultHeuristic = "UsernameDefaultHeuristic",
    PasswordDefaultHeuristic = "PasswordDefaultHeuristic"
}


export class EntryDto {
    db: DatabaseDto;
    parent: GroupSummaryDto;
    iconImageData: string;
    alwaysAutoFill: boolean;
    alwaysAutoSubmit: boolean;
    neverAutoFill: boolean;
    neverAutoSubmit: boolean;
    priority: number;
    uRLs: string[];
    matchAccuracy: number;
    hTTPRealm: string;
    uniqueID: string;
    title: string;
    formFieldList: FieldDto[];
}

export class EntryDto2 {
    urls: string[];
    realm: string;
    title: string;
    fields: FieldDto2[];
    behaviour?: EntryAutomationBehaviour;
    uniqueID: string;
    parent: LightGroupDto2;
    icon: Icon;
    db: DatabaseDto2;
    matchAccuracy: number;
    // matcherConfigs: EntryMatcherConfig[]; // not implemented yet - KPRPC_FEATURE_ENTRY_CLIENT_MATCHERS
    authenticationMethods: string[];
    // The entry's passkey summary (F5). Output only, and absent when the entry has no live passkey.
    passkey?: { rpId: string; userName: string; credentialId: string; siteUnknown: boolean };
    // ISO 8601 UTC (yyyy-MM-ddTHH:mm:ssZ). Absent when the entry does not expire. Output only.
    expiryTime?: string;
    // Output only (KPRPC_FEATURE_PASSWORD_LEAK_STATUS). true when the HIBP Offline Check plugin
    // recorded the password as pwned, false when it recorded it as secure. Absent when unknown.
    passwordLeaked?: boolean;
    // Output only. The breach count, only when passwordLeaked is true and a count is known.
    passwordLeakCount?: number;
}

export class LightEntryDto2 {
    urls: string[];
    title: string;
    uniqueID: string;
    usernameName: string;
    usernameValue: string;
    icon: Icon;
    authenticationMethods: string[];
    // The entry's passkey summary (F5). Output only, and absent when the entry has no live passkey.
    passkey?: { rpId: string; userName: string; credentialId: string; siteUnknown: boolean };
    // ISO 8601 UTC (yyyy-MM-ddTHH:mm:ssZ). Absent when the entry does not expire. Output only.
    expiryTime?: string;
    // Output only (KPRPC_FEATURE_PASSWORD_LEAK_STATUS). true when the HIBP Offline Check plugin
    // recorded the password as pwned, false when it recorded it as secure. Absent when unknown.
    passwordLeaked?: boolean;
    // Output only. The breach count, only when passwordLeaked is true and a count is known.
    passwordLeakCount?: number;
}

export class Icon {
    index?: string;
    refId?: string;
    base64?: string;
}

// One item of an icon list in an IconCollection. For custom icons id is the hex icon UUID; for
// standard icons it is the index as a string ("0" to "68"). icon is base64.
export class IconCollectionItemDto {
    id: string;
    icon: string;
}

// Wire shape of KeePassRPC's IconCollection (returned by AllIcons and inside AllDatabasesAndIcons),
// confirmed against the golden responses from the C# server. databaseIcon is "" when there is none.
export class IconCollectionDto {
    databaseFilename?: string;
    databaseIcon?: string;
    customIcons?: IconCollectionItemDto[];
    standardIcons?: IconCollectionItemDto[];
}

// One element of the AllDatabasesAndIcons response (KPRPC v2, KPRPC_FEATURE_ICON_REFERENCES).
export class DatabaseAndIconsDto2 {
    database: DatabaseDto2;
    icons: IconCollectionDto;
}

export class EntrySummaryDto {
    iconImageData: string;
    uRLs: string[];
    uniqueID: string;
    title: string;
    usernameValue: string;
    usernameName: string;
}

// tslint:disable-next-line:class-name
export class FieldDto {
    displayName: string;

    // "name" attribute on the HTML form element
    name: string;

    // "value" attribute on the HTML form element
    value: string;

    // "id" attribute on the HTML form element
    id: string;

    // "type" attribute on the HTML form element
    type: FormFieldTypeDTO;

    page: number;
}

export enum FormFieldTypeDTO {
    radio = "FFTradio",
    username = "FFTusername",
    text = "FFTtext",
    password = "FFTpassword",
    select = "FFTselect",
    checkbox = "FFTcheckbox"
}

export class FieldDto2 {
    // a base64 encoded 128bit unique ID.
    uuid: string;

    // display name, not form field name attribute. Omitted by the server when not set.
    name?: string;

    // e.g. "Username" for a KeePass Property or "." for this object
    valuePath: string;

    // When set by server, should be set iff valuePath == "."
    // Can be set to new value by client no matter what the valuePath is
    // Omitted by the server unless valuePath == "."
    value?: string;

    // Set only by server. This is the value we use for all rendering, form filling, etc.
    resolvedValue: string;

    // Fields with multiple positive page numbers are effectively treated as multiple Entries
    // when Kee assesses potential matches and field candidates to fill. Other clients might
    // use for similar logical grouping purposes.
    page: number = 1;

    // A conceptual category, rather than a specific name or representation of that type.
    // E.g. an HTML radio button is just one specific representation of the concept of a
    // field that we will match based upon pre-existing data included in a web page.
    type: FieldTypeEnum;

    // If null, behaviour depends on inherited behaviour of database this field is contained within.
    placeholderHandling?: PlaceholderHandling;

    // All the ways we could consider that this field is a match/block. Could be related to
    // information we have in the server but at least initially it's only going to be used
    // by the client to evaluate conditions that only it knows (e.g. the DOM state of an
    // HTML page). Initially we expect a single config per Field but we might relax that
    // for some clients in future so store an array just in case.
    matcherConfigs: FieldMatcherConfig[];

    public constructor(init?: Partial<FieldDto2>) {
        Object.assign(this, init);
    }
}


// How we can locate a field in the client. At least one property must be set.
// Not all versions of all clients will act upon the hints here and the
// weighting they apply to each factor may vary
// An array property matches if any of its items match.
export class FieldMatcher {
    matchLogic?: MatcherLogic; // default to Client initially
    ids?: string[]; // HTML id attribute. Omitted by the server when null
    names?: string[]; // HTML name attribute. Omitted by the server when null
    types?: string[]; // HTML input type. Omitted by the server when null
    queries?: string[]; // HTML DOM select query. Omitted by the server when null
    labels?: string[]; // HTML Label or otherwise visible UI label. Omitted by the server when null
    autocompleteValues?: string[]; // HTML autocomplete attribute values. Omitted by the server when null
    maxLength?: number; // max chars allowed in a candidate field for this to match
    minLength?: number; // min chars allowed in a candidate field for this to match

    public constructor(init?: Partial<FieldMatcher>) {
        Object.assign(this, init);
    }
}

export class FieldMatcherConfig {
    matcherType?: FieldMatcherType;
    customMatcher?: FieldMatcher;
    weight?: number; // 0 = client decides or ignores locator
    actionOnMatch?: MatchAction;

    public constructor(init?: Partial<FieldMatcherConfig>) {
        Object.assign(this, init);
    }

    // public static forSingleClientMatch(id: string, name: string, fft: kfDm.keeFormFieldType): FieldMatcherConfig {
    //     var htmlType = Utilities.FormFieldTypeToHtmlType(fft);
    //     return FieldMatcherConfig.forSingleClientMatchHtmlType(id, name, htmlType);
    // }

    public static defaultForType(type: FieldTypeEnum): FieldMatcherConfig {
        // We should already have a matcher config but in case a bug means it is missing,
        // we can use this method to infer one from only the type of the field. It's
        // never going to be very accurate but keeps things working.
        if (type == FieldTypeEnum.Password) {
            return new FieldMatcherConfig(
                {
                    matcherType: FieldMatcherType.PasswordDefaultHeuristic
                }
            );
        } else if (type == FieldTypeEnum.Text) {
            return new FieldMatcherConfig(
                {
                    matcherType: FieldMatcherType.UsernameDefaultHeuristic
                }
            );
        } else {
            return new FieldMatcherConfig(
                {
                    customMatcher: new FieldMatcher(
                        {
                            ids: [],
                            names: [],
                            types: [fieldTypeEnumToDOMTypeEstimate(type)],
                            queries: []
                        })
                }
            );
        }
    }

    public static forSingleClientMatchHtmlType(id: string, name: string, htmlType: string, domSelector?: string): FieldMatcherConfig {
        return new FieldMatcherConfig(
            {
                customMatcher: new FieldMatcher(
                    {
                        ids: !id ? [] : [id],
                        names: !name ? [] : [name],
                        types: !htmlType ? [] : [htmlType],
                        queries: !domSelector ? [] : [domSelector]
                    })
            });
    }

    public static fromLocator(locator: Locator, defaultMatcherType?: FieldMatcherType) {
        const custom = this.forSingleClientMatchHtmlType(locator.id, locator.name, locator.type, locator.query);
        // T2.2: labels and autocomplete values are cleaned here, at the wire boundary, so the
        // Locator keeps what the page provided. Empty lists are left out of the matcher.
        const labels = cleanMatcherLabels(locator.labels);
        const autocompleteValues = cleanAutocompleteValues(locator.autocompleteValues);
        if (labels.length) custom.customMatcher.labels = labels;
        if (autocompleteValues.length) custom.customMatcher.autocompleteValues = autocompleteValues;
        if (defaultMatcherType) {
            // We ignore custom.customMatcher.types but maybe will need/want to consider it more carefully in future - e.g. a DOM type hint for a username might help?
            // The collapse check uses the cleaned values, so a field whose only data was dropped
            // (for example a lone new-password autocomplete value) gets the default matcher.
            if ((custom.customMatcher.ids?.length ?? 0) === 0
            && (custom.customMatcher.names?.length ?? 0) === 0
            && (custom.customMatcher.queries?.length ?? 0) === 0
            && (custom.customMatcher.autocompleteValues?.length ?? 0) === 0
            && (custom.customMatcher.labels?.length ?? 0) === 0) {
                return new FieldMatcherConfig(
                    {
                        matcherType: defaultMatcherType
                    }
                );
            }
        }
        return custom;
    }

    // T2.1: builds the matcher to store when a field's locator changed, from the stored matcher it
    // replaces and the matcher built from the new locator. Only the members that Kee models from the
    // Locator come from `built`: the first id, name, type and query, the whole labels and
    // autocompleteValues lists, and the matcherType. Everything else in `stored` is kept: matchLogic,
    // weight, actionOnMatch, min/maxLength, and the second and later ids, names, types and queries.
    //
    // Arrays: the first element is the modelled slot. A new value replaces it, and an empty new value
    // removes it. Later elements are kept as they are. The server has no notion of an empty first
    // slot, so when a cleared slot is followed by stored extras, the first extra moves up and the
    // Locator reads it on the next load. KeePass's field editor only edits the first value, so this
    // is rare.
    //
    // Default-heuristic collapse: if the new locator has nothing that identifies a field, `built` is a
    // default heuristic matcher. The server ignores a customMatcher next to a default type, and the
    // stored customMatcher described the locator that has just been removed, so its ids, names,
    // queries, matchLogic and lengths are dropped. weight and actionOnMatch describe the field rather
    // than the locator, so they are kept.
    //
    // A missing stored config gives `built`. A missing or empty array is treated as empty.
    public static mergeModelled(stored: FieldMatcherConfig | undefined, built: FieldMatcherConfig): FieldMatcherConfig {
        if (!stored) return new FieldMatcherConfig({ ...built });

        const fieldLevel: Partial<FieldMatcherConfig> = {};
        if (stored.weight !== undefined) fieldLevel.weight = stored.weight;
        if (stored.actionOnMatch !== undefined) fieldLevel.actionOnMatch = stored.actionOnMatch;

        if (built.matcherType !== undefined) {
            return new FieldMatcherConfig({ ...fieldLevel, matcherType: built.matcherType });
        }
        if (!stored.customMatcher || !built.customMatcher) {
            return new FieldMatcherConfig({ ...fieldLevel, customMatcher: built.customMatcher });
        }

        const s = stored.customMatcher;
        const b = built.customMatcher;
        const customMatcher = new FieldMatcher({
            ...s,
            ids: replaceModelledSlot(s.ids, b.ids),
            names: replaceModelledSlot(s.names, b.names),
            types: replaceModelledSlot(s.types, b.types),
            queries: replaceModelledSlot(s.queries, b.queries),
            labels: b.labels,
            autocompleteValues: b.autocompleteValues
        });
        return new FieldMatcherConfig({
            ...fieldLevel,
            matcherType: stored.matcherType === FieldMatcherType.Custom ? stored.matcherType : undefined,
            customMatcher
        });
    }
}

// The first element of `built` (empty when the locator has no value) replaces the first element of
// `stored`. Later elements of `stored` are kept.
function replaceModelledSlot(stored: string[] | undefined, built: string[] | undefined): string[] {
    const rest = (stored ?? []).slice(1);
    const first = built?.[0];
    return first ? [first, ...rest] : rest;
}

const MAX_MATCHER_LABELS = 5;
const MAX_MATCHER_LABEL_LENGTH = 100;
// Autocomplete values that do not identify the login field an entry fills. new-password describes
// the form the entry was saved from (a registration or password change), not the field it fills.
const IGNORED_AUTOCOMPLETE_VALUES = ["new-password", "on", "off"];

// Cleans the visible labels of a field before they are sent as matcher data (T2.2).
// Whitespace is collapsed, empty and case-insensitive duplicate labels are dropped, each label is
// capped at 100 characters, and at most 5 labels are kept.
export function cleanMatcherLabels(labels: string[] | undefined): string[] {
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const label of labels ?? []) {
        const text = Array.from((label ?? "").replace(/\s+/g, " ").trim())
            .slice(0, MAX_MATCHER_LABEL_LENGTH)
            .join("")
            .trim();
        const key = text.toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        cleaned.push(text);
        if (cleaned.length === MAX_MATCHER_LABELS) break;
    }
    return cleaned;
}

// Cleans the autocomplete values of a field before they are sent as matcher data (T2.2).
// Values are trimmed, the ignored values above are dropped, and empty and case-insensitive
// duplicate values are removed.
export function cleanAutocompleteValues(values: string[] | undefined): string[] {
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const value of values ?? []) {
        const text = (value ?? "").trim();
        const key = text.toLowerCase();
        if (!key || seen.has(key) || IGNORED_AUTOCOMPLETE_VALUES.includes(key)) continue;
        seen.add(key);
        cleaned.push(text);
    }
    return cleaned;
}


export enum MatchAction { TotalMatch = "TotalMatch", TotalBlock = "TotalBlock", WeightedMatch = "WeightedMatch", WeightedBlock = "WeightedBlock" }

export enum MatcherLogic { Client = "Client", All = "All", Any = "Any" }

// A password profile sent with GeneratePasswordFromProfile (KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE).
// Mirrors KeePassRPC's CustomPasswordProfileDto, which uses lower-camel-case JSON names.
// The server validates it and intersects the sets with allowedChars. See src/common/passwordRulesProfile.ts.
export interface CustomPasswordProfile {
    length: number;
    allowedChars: string;
    requiredCharSets: string[];
    maxConsecutiveRepeats: number;
    excludeLookAlike: boolean;
    noRepeatingCharacters: boolean;
}

// A JSON-RPC error reply: { id, error } with no result. A reply of { id, result: null } is a valid success.
export class JSONRPCErrorDto {
    name: string; // "JSONRPCError"
    message: string;
    errors?: { name: string; message: string }[];
}

export class JSONRPCErrorResponseDto {
    id: number;
    error: JSONRPCErrorDto;
}
