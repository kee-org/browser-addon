import { Icon, IconResolver } from "./Icon";
import { Database } from "./Database";
import { utils } from "../utils";
import { Field } from "./Field";
import { DatabaseDto, DatabaseDto2, EntryAutomationBehaviour, EntryDto, EntryDto2, FieldTypeEnum, FormFieldTypeDTO, Icon as IconDto } from "./KPRPCDTOs";
import { DatabaseSummary } from "./DatabaseSummary";
import { GroupSummary } from "./GroupSummary";
import { KeeLog } from "../Logger";
import { ExpiryChange, expiryDtoValue } from "../expiry";

// Although we use uuids for Fields and possibly Locators, we don't allow them to exist outside of their parent entry.

// A sign-in step of a multi-step entry and the indexes (into Entry.fields) of its fields. The
// "unassigned" group holds the fields that have no usable step number.
export type StepGroup = { step: number | "unassigned"; fieldIndexes: number[] };

function isStepNumber(step: unknown): step is number {
    return Number.isInteger(step) && (step as number) > 0;
}

// The passkey of a v2 entry, as the server summarises it: no key material. credentialId is the
// passkey's id (base64url). It is used only to ask the server to remove this passkey (F5), so it is
// never sent to a page (see withoutPasskeySummaries in background/passkeySummaries.ts). siteUnknown: the site says
// this passkey no longer exists.
export interface EntryPasskey {
    rpId: string;
    userName: string;
    credentialId: string;
    siteUnknown: boolean;
}

export class Entry {
    // array of URL strings (normally just one is needed
    // but a given entry can be associated with more than one site
    // or with multiple pages on that site)
    readonly URLs: string[];

    // How accurate is the best URL match for this entry (only set if entry
    // was supplied in response to certain search requests). Higher = closer match
    readonly matchAccuracy: number;

    // The realm of a HTTP authentication request
    readonly httpRealm: string;

    // The index of the otherField which we will treat as the username in KeePass
    // readonly usernameIndex: number;

    readonly fields: Field[];

    // The KeePass entry's uniqueID (if known)
    readonly uuid: string;

    // The title of the KeePass entry (auto-generated from the page title by default,
    // or the page URL's hostname if no title is set)
    readonly title: string;

    readonly icon: Icon;

    // When the entry expires, as an ISO 8601 UTC string (yyyy-MM-ddTHH:mm:ssZ). Undefined means
    // the entry does not expire or the server did not say. Kept as a string, not a Date, so it
    // survives JSON round trips. Read-only from the server: it is displayed and matched on, and
    // written only through expiryChange.
    readonly expiryTime?: string;

    // The expiry the user chose to write on the next save (see common/expiry.ts). Undefined means
    // keep the stored expiry, and the outgoing DTO then has no expiryTime member. Only used by
    // Entry.toKPRPCEntryDTO2 when the caller asks for expiry writes.
    readonly expiryChange?: ExpiryChange;

    // The server's authenticationMethods for a v2 entry (for example ["password"], ["passkey"] or
    // ["password", "passkey"]). Passthrough only: the UI never edits it. It is sent back unchanged on
    // UpdateEntry (see toKPRPCEntryDTO2), so a save cannot rewrite a passkey entry as password-only.
    // Undefined for entries from v1 sessions and for new entries, which send ["password"].
    readonly authenticationMethods?: string[];

    // The passkey on this v2 entry, if it has one (see EntryPasskey). Passthrough data like
    // authenticationMethods: it is shown in the popup and never sent back to the server.
    readonly passkey?: EntryPasskey;

    // Whether the password appeared in a data breach. Undefined when the status is unknown.
    // Output only: never sent to the server. Shown as a warning in the UI.
    readonly passwordLeaked?: boolean;
    // The breach count, only when passwordLeaked is true and the count is known.
    readonly passwordLeakCount?: number;

    readonly parentGroup: GroupSummary;

    readonly alwaysAutoFill: boolean;
    readonly alwaysAutoSubmit: boolean;
    readonly neverAutoFill: boolean;
    readonly neverAutoSubmit: boolean;

    readonly database: DatabaseSummary;

    // How relevant this entry is to the current form in
    // the browser - transient (not stored in KeePass)
    //TODO:4 put all match data into a new object?
    relevanceScore: number;
    lowFieldMatchRatio: any;
    formIndex: number;
    entryIndex: number;
    isPreferredMatch?: boolean;
    // Set on the page's copies when an earlier step of this sign-in chose this entry
    isFlowMatch?: boolean;
    // The step of this entry that matched the page's form, or "all" for the whole entry. Set on the
    // page's per-form copies only.
    matchedStep?: number | "all";

    constructor(e: Partial<Entry>) {
        this.alwaysAutoFill = e.alwaysAutoFill || false;
        this.alwaysAutoSubmit = e.alwaysAutoSubmit || false;
        this.neverAutoFill = e.neverAutoFill || false;
        this.neverAutoSubmit = e.neverAutoSubmit || false;
        this.URLs = e.URLs || [];
        this.fields = e.fields || [];
        this.httpRealm = e.httpRealm || "";
        this.parentGroup = e.parentGroup || null;
        this.uuid = e.uuid || utils.newGUID();
        this.title = e.title || "";
        this.matchAccuracy = e.matchAccuracy || 0;
        this.icon = e.icon || { version: 1, iconImageData: "" };
        this.expiryTime = e.expiryTime;
        this.expiryChange = e.expiryChange;
        this.authenticationMethods = e.authenticationMethods;
        this.passkey = e.passkey;
        this.passwordLeaked = e.passwordLeaked;
        this.passwordLeakCount = e.passwordLeakCount;
        this.database = e.database || new Database({});
        this.relevanceScore = e.relevanceScore;
        this.lowFieldMatchRatio = e.lowFieldMatchRatio;
        this.formIndex = e.formIndex;
        this.entryIndex = e.entryIndex;
        this.isPreferredMatch = e.isPreferredMatch;
        this.isFlowMatch = e.isFlowMatch;
        this.matchedStep = e.matchedStep;
    }

    // Returns the server's breach flag if it is a boolean, otherwise undefined. null and an absent
    // value are not logged; any other invalid value is logged as a warning and dropped.
    public static parsePasswordLeaked(value: unknown): boolean | undefined {
        if (value === undefined || value === null) return undefined;
        if (typeof value === "boolean") return value;
        KeeLog.warn(`Ignoring invalid passwordLeaked from KeePassRPC: ${String(value)}`);
        return undefined;
    }

    // Returns the server's breach count if it is a non-negative safe integer, otherwise undefined.
    // null and an absent value are not logged; any other invalid value is logged as a warning.
    public static parsePasswordLeakCount(value: unknown): number | undefined {
        if (value === undefined || value === null) return undefined;
        if (Number.isSafeInteger(value) && (value as number) >= 0) return value as number;
        KeeLog.warn(`Ignoring invalid passwordLeakCount from KeePassRPC: ${String(value)}`);
        return undefined;
    }

    public static getUsernameField(entry: Entry) {
        return entry.fields.find(f => f.type === "text");
    }
    public static getPasswordField(entry: Entry) {
        return entry.fields.find(f => f.type === "password");
    }

    // True only when the server's authenticationMethods is exactly ["passkey"]: an entry that holds
    // nothing but a passkey. Kee never fills such an entry. Works on an EntrySummary too. Case-sensitive,
    // like the wire values. False when the value is absent (v1 entries, new entries).
    public static isPasskeyOnly(entry: { authenticationMethods?: string[] }): boolean {
        const methods = entry?.authenticationMethods;
        return Array.isArray(methods) && methods.length === 1 && methods[0] === "passkey";
    }

    // True when the server's authenticationMethods includes "passkey", whether or not the entry also
    // has a password. Used for the popup chip only, so an entry is never filled or hidden because of it.
    public static hasPasskey(entry: { authenticationMethods?: string[] }): boolean {
        const methods = entry?.authenticationMethods;
        return Array.isArray(methods) && methods.includes("passkey");
    }

    // Groups the fields of a multi-step entry by their step. An entry has several steps when its
    // fields carry more than one distinct positive step number. Fields without a usable step go in
    // a final "unassigned" group, if there is one. Returns [] for an entry with at most one step.
    public static stepGroups(entry: Entry): StepGroup[] {
        const steps = [...new Set(entry.fields.map(f => f.step).filter(isStepNumber))].sort(
            (a, b) => a - b
        );
        if (steps.length <= 1) return [];

        const groups: StepGroup[] = steps.map(step => ({
            step,
            fieldIndexes: entry.fields.reduce<number[]>(
                (indexes, f, i) => (f.step === step ? [...indexes, i] : indexes),
                []
            )
        }));
        const unassigned = entry.fields.reduce<number[]>(
            (indexes, f, i) => (isStepNumber(f.step) ? indexes : [...indexes, i]),
            []
        );
        if (unassigned.length > 0) groups.push({ step: "unassigned", fieldIndexes: unassigned });
        return groups;
    }

    public static isMultiStep(entry: Entry): boolean {
        return Entry.stepGroups(entry).length > 0;
    }

    // The number of numbered steps. Zero for a single-step entry, whatever its unassigned fields.
    public static stepCount(entry: Entry): number {
        return Entry.stepGroups(entry).filter(g => g.step !== "unassigned").length;
    }

    // The fields to fill or match for one step. A numbered step's group also includes the unassigned
    // fields, so data written by older tools is not left out. "all", no step and a single-step entry
    // give every field. So does a step number the entry does not have. The entry's field order is kept.
    public static fieldsForStep(entry: Entry, matchedStep: number | "all" | undefined): Field[] {
        const groups = Entry.stepGroups(entry);
        if (matchedStep === undefined || matchedStep === "all" || groups.length === 0) {
            return entry.fields;
        }
        const numbered = groups.find(g => g.step === matchedStep);
        if (!numbered) return entry.fields;
        const unassigned = groups.find(g => g.step === "unassigned");
        const indexes = new Set([...numbered.fieldIndexes, ...(unassigned?.fieldIndexes ?? [])]);
        return entry.fields.filter((_, i) => indexes.has(i));
    }

    // Returns the server's expiry time if it is a string that Date.parse accepts, otherwise undefined.
    // An absent value is not logged; any other invalid value is logged as a warning.
    public static parseExpiryTime(value: unknown): string | undefined {
        if (value === undefined) return undefined;
        if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return value;
        KeeLog.warn(`Ignoring invalid entry expiryTime from KeePassRPC: ${String(value)}`);
        return undefined;
    }

    // Returns a copy of the server's authenticationMethods if it is an array of strings (an empty
    // array included), otherwise undefined. An absent value is not logged; any other invalid value is
    // logged as a warning and dropped.
    public static parseAuthenticationMethods(value: unknown): string[] | undefined {
        if (value === undefined) return undefined;
        if (Array.isArray(value) && value.every(m => typeof m === "string")) return [...value];
        KeeLog.warn(`Ignoring invalid authenticationMethods from KeePassRPC: ${String(value)}`);
        return undefined;
    }

    // Returns a copy of the server's passkey summary when every member is valid, otherwise undefined.
    // An absent or null value is not logged; any other invalid value is logged as a warning (its
    // content is never logged, because it contains a credential id).
    public static parsePasskey(value: unknown): EntryPasskey | undefined {
        if (value === undefined || value === null) return undefined;
        const p = value as Record<string, unknown>;
        if (
            typeof value === "object" &&
            !Array.isArray(value) &&
            typeof p.rpId === "string" && p.rpId.length > 0 && p.rpId.length <= 253 &&
            typeof p.userName === "string" && p.userName.length <= 512 &&
            typeof p.credentialId === "string" && /^[A-Za-z0-9_-]{1,1400}$/.test(p.credentialId) &&
            typeof p.siteUnknown === "boolean"
        ) {
            return {
                rpId: p.rpId,
                userName: p.userName,
                credentialId: p.credentialId,
                siteUnknown: p.siteUnknown
            };
        }
        KeeLog.warn("Ignoring invalid passkey summary from KeePassRPC");
        return undefined;
    }

    public static fromKPRPCEntryDTO(entryDto: EntryDto, db: DatabaseSummary) {
        const sortedFields: Field[] = [];
        const usernameIndex = entryDto.formFieldList.findIndex(
            f => f.type === FormFieldTypeDTO.username
        );

        const unsortedFields = entryDto.formFieldList.map(f => Field.fromKPRPCFieldDTO(f));
        const firstPasswordIndex = unsortedFields.findIndex(f => f.type === "password");

        if (usernameIndex > -1) {
            sortedFields.push(unsortedFields[usernameIndex]);
        }
        if (firstPasswordIndex > -1) {
            sortedFields.push(unsortedFields[firstPasswordIndex]);
        }
        unsortedFields.forEach((f, i) => {
            if (i !== usernameIndex && i !== firstPasswordIndex) {
                sortedFields.push(f);
            }
        });

        const entry = new Entry({
            URLs: entryDto.uRLs,
            neverAutoFill: entryDto.neverAutoFill,
            alwaysAutoFill: entryDto.alwaysAutoFill,
            neverAutoSubmit: entryDto.neverAutoSubmit,
            alwaysAutoSubmit: entryDto.alwaysAutoSubmit,
            icon: { version: 1, iconImageData: entryDto.iconImageData },
            parentGroup: GroupSummary.fromKPRPCGroupSummaryDTO(entryDto.parent),
            database: db,
            matchAccuracy: entryDto.matchAccuracy,
            httpRealm: entryDto.hTTPRealm,
            uuid: entryDto.uniqueID,
            title: entryDto.title,
            fields: sortedFields
        });

        return entry;
    }

    // FindLogins/FindEntries results carry the db summary on every entry. Entries from
    // different databases in one session response must keep their own database identity.
    // fallbackDbDto is the first result's db, used only if the entry has no db of its own.
    public static fromKPRPCFindResultDTO(entryDto: EntryDto, fallbackDbDto: DatabaseDto) {
        const dbDto = entryDto.db ?? fallbackDbDto;
        return Entry.fromKPRPCEntryDTO(
            entryDto,
            DatabaseSummary.fromKPRPCDatabaseSummaryDTO(dbDto)
        );
    }

    // resolverFor gives the icon resolver for a database file name. The entry's own database
    // is looked up first, so each entry resolves icons against its own database.
    public static fromKPRPCFindResultDTO2(
        entryDto: EntryDto2,
        fallbackDbDto: DatabaseDto2,
        resolverFor?: (dbFileName: string) => IconResolver
    ) {
        const dbDto = entryDto.db ?? fallbackDbDto;
        const resolver = resolverFor?.(dbDto.fileName);
        return Entry.fromKPRPCEntryDTO2(
            entryDto,
            DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(dbDto, resolver),
            resolver
        );
    }

    public static fromKPRPCEntryDTO2(entryDto: EntryDto2, db: DatabaseSummary, resolver?: IconResolver) {
        const sortedFields: Field[] = [];

        const usernameIndex = entryDto.fields.findIndex(
            f => f.valuePath === "UserName"
        );
        const passwordIndex = entryDto.fields.findIndex(
            f => f.valuePath === "Password"
        );

        const unsortedFields = entryDto.fields.map(f => Field.fromKPRPCFieldDTO2(f));

        if (usernameIndex > -1) {
            sortedFields.push(unsortedFields[usernameIndex]);
        }
        if (passwordIndex > -1) {
            sortedFields.push(unsortedFields[passwordIndex]);
        }
        unsortedFields.forEach((f, i) => {
            if (i !== usernameIndex && i !== passwordIndex) {
                sortedFields.push(f);
            }
        });

        let alwaysAutoFill;
        let neverAutoFill;
        let alwaysAutoSubmit;
        let neverAutoSubmit;

        switch (entryDto.behaviour ?? EntryAutomationBehaviour.Default) {
            case EntryAutomationBehaviour.AlwaysAutoFill:
                alwaysAutoFill = true;
                neverAutoFill = false;
                alwaysAutoSubmit = false;
                neverAutoSubmit = false;
                break;
            case EntryAutomationBehaviour.NeverAutoSubmit:
                alwaysAutoFill = false;
                neverAutoFill = false;
                alwaysAutoSubmit = false;
                neverAutoSubmit = true;
                break;
            case EntryAutomationBehaviour.AlwaysAutoFillAlwaysAutoSubmit:
                alwaysAutoFill = true;
                neverAutoFill = false;
                alwaysAutoSubmit = true;
                neverAutoSubmit = false;
                break;
            case EntryAutomationBehaviour.NeverAutoFillNeverAutoSubmit:
                alwaysAutoFill = false;
                neverAutoFill = true;
                alwaysAutoSubmit = false;
                neverAutoSubmit = true;
                break;
            case EntryAutomationBehaviour.AlwaysAutoFillNeverAutoSubmit:
                alwaysAutoFill = true;
                neverAutoFill = false;
                alwaysAutoSubmit = false;
                neverAutoSubmit = true;
                break;
            default:
                // Default, or a value this client does not recognise
                alwaysAutoFill = false;
                neverAutoFill = false;
                alwaysAutoSubmit = false;
                neverAutoSubmit = false;
                break;
        }

        const entry = new Entry({
            URLs: entryDto.urls,
            neverAutoFill: neverAutoFill,
            alwaysAutoFill: alwaysAutoFill,
            neverAutoSubmit: neverAutoSubmit,
            alwaysAutoSubmit: alwaysAutoSubmit,
            icon: Icon.fromDto2(entryDto.icon, resolver),
            parentGroup: GroupSummary.fromKPRPCLightGroupDTO(entryDto.parent),
            database: db,
            matchAccuracy: entryDto.matchAccuracy,
            httpRealm: entryDto.realm,
            uuid: entryDto.uniqueID,
            title: entryDto.title,
            expiryTime: Entry.parseExpiryTime(entryDto.expiryTime),
            passwordLeaked: Entry.parsePasswordLeaked(entryDto.passwordLeaked),
            passwordLeakCount: Entry.parsePasswordLeakCount(entryDto.passwordLeakCount),
            authenticationMethods: Entry.parseAuthenticationMethods(entryDto.authenticationMethods),
            passkey: Entry.parsePasskey(entryDto.passkey),
            fields: sortedFields
        });


        return entry;
    }

    public static toKPRPCEntryDTO(entry: Entry) {
        const entryDto = new EntryDto();
        entryDto.alwaysAutoFill = entry.alwaysAutoFill;
        entryDto.alwaysAutoSubmit = entry.alwaysAutoSubmit;
        entryDto.formFieldList = entry.fields.map((f, i) => Field.toKPRPCFieldDTO(f, i === 0));
        entryDto.hTTPRealm = entry.httpRealm;
        entryDto.iconImageData = entry.icon.iconImageData;
        entryDto.neverAutoFill = entry.neverAutoFill;
        entryDto.neverAutoSubmit = entry.neverAutoSubmit;
        entryDto.title = entry.title;
        entryDto.uRLs = entry.URLs;
        return entryDto;
    }

    // writeExpiry: whether the server accepts expiryTime on AddEntry/UpdateEntry (see
    // FeatureFlags.serverSupportsEntryExpiryWrite). Off by default, so an expiry is only ever sent
    // when the caller knows the server takes it. With it off, or with no expiryChange, the member
    // is left out.
    // The passkey (EntryPasskey) is never written: this method builds the DTO member by member, so a
    // passkey summary on the entry cannot reach the server through it.
    // forAdd: the DTO is for AddEntry. Kee only ever adds password entries (passkeys are created by
    // CreatePasskey), so the stored authenticationMethods of an entry it was copied from are not sent.
    public static toKPRPCEntryDTO2(entry: Entry, writeExpiry = false, forAdd = false) {
        const entryDto = new EntryDto2();

        // The four flags are collapsed into the six server behaviours. The mapping is lossy on
        // purpose (decision D1): auto-submit only happens inside the auto-fill branch of the
        // content script, so alwaysAutoSubmit implies alwaysAutoFill, and neverAutoFill implies
        // neverAutoSubmit. Those are the same collapses the server makes when converting v1 entries.
        // AddEntry applies `behaviour` to the new entry, but UpdateEntry ignores it and keeps the
        // behaviour already stored in KeePass.
        if (entry.neverAutoFill) {
            entryDto.behaviour = EntryAutomationBehaviour.NeverAutoFillNeverAutoSubmit;
        } else if (entry.alwaysAutoSubmit) {
            entryDto.behaviour = EntryAutomationBehaviour.AlwaysAutoFillAlwaysAutoSubmit;
        } else if (entry.alwaysAutoFill && entry.neverAutoSubmit) {
            entryDto.behaviour = EntryAutomationBehaviour.AlwaysAutoFillNeverAutoSubmit;
        } else if (entry.neverAutoSubmit) {
            entryDto.behaviour = EntryAutomationBehaviour.NeverAutoSubmit;
        } else if (entry.alwaysAutoFill) {
            entryDto.behaviour = EntryAutomationBehaviour.AlwaysAutoFill;
        } else {
            entryDto.behaviour = EntryAutomationBehaviour.Default;
        }

        // valuePath is assigned by role, not by position: the username and password may be absent
        // or not first (e.g. a password-only entry), and the server writes UserName/Password fields
        // into KeePass's own UserName and Password strings.
        const usernameField = Entry.getUsernameField(entry);
        const passwordField = Entry.getPasswordField(entry);
        // An empty username is left out. A save from a password-only form still has the blank username
        // field of the new-entry template, and a missing UserName is blank on the server anyway
        // (DTOV2_REMAINING_WORK.md section 1.3).
        entryDto.fields = entry.fields
            .filter(f => !(f === usernameField && f.value === ""))
            .map(f => {
                const role = f === usernameField ? "username" : f === passwordField ? "password" : "other";
                return Field.toKPRPCFieldDTO2(f, role);
            });
        entryDto.realm = entry.httpRealm;
        // Omit the icon when there is none: the server treats an empty base64 string as a decode
        // failure and swallows it, so leaving the member out gives the same default key icon.
        if (entry.icon.iconImageData) {
            // Standard and custom icons the server sent go back as their index or refId, so the server
            // keeps the existing icon instead of storing our copy of it as a new one. Anything else
            // (a favicon, or an icon the server did not identify) goes as base64.
            if (entry.icon.index) {
                entryDto.icon = { index: entry.icon.index };
            } else if (entry.icon.refId) {
                entryDto.icon = { refId: entry.icon.refId };
            } else {
                entryDto.icon = { base64: entry.icon.iconImageData };
            }
        }
        entryDto.title = entry.title;
        entryDto.urls = entry.URLs;
        // Keep (undefined) leaves the member out, so UpdateEntry keeps the stored expiry. "never" is
        // "" and a preset is its ISO string (expiryDtoValue).
        const expiry = writeExpiry ? expiryDtoValue(entry.expiryChange) : undefined;
        if (expiry !== undefined) entryDto.expiryTime = expiry;
        // No uniqueID: the server ignores it on AddEntry and UpdateEntry (T1.7, §1.3).
        // The stored methods go back as they were read (a copy, so the DTO never shares the model's
        // array). An entry with none stored (a new entry, or one from a v1 session), and every AddEntry,
        // gets ["password"].
        entryDto.authenticationMethods = entry.authenticationMethods && !forAdd
            ? [...entry.authenticationMethods]
            : ["password"];
        return entryDto;
    }
}
