import { randomBytes } from "crypto";
import {
    BEHAVIOUR_NAMES,
    FIELD_TYPE_NAMES,
    MATCHER_TYPE_NAMES,
    MATCHER_LOGIC_NAMES,
    MATCH_ACTION_NAMES,
    MockCustomIcon,
    MockDatabase,
    MockEntry,
    MockField,
    MockMatcher,
    PLACEHOLDER_HANDLING_NAMES,
    PLACEHOLDER_PATTERN,
    VALUE_PATH_NAMES,
    WireBehaviour,
    WireFieldType,
    WireValuePath,
    v1BehaviourFor
} from "./vaultModel";

// What the server does with the entries a client writes (AddEntry, UpdateEntry, AddLogin,
// UpdateLogin). See DTOV2_REMAINING_WORK.md section 1.3. Input the real server (Jayrock and
// setPwEntryFromEntry2) would refuse throws a WireError, which the mock turns into a JSON-RPC error
// and a recorded unexpected call, so a test fails on it.

export class WireError extends Error {}

const V1_FIELD_TYPE_NAMES = [
    "FFTradio",
    "FFTusername",
    "FFTtext",
    "FFTpassword",
    "FFTselect",
    "FFTcheckbox"
] as const;

// What a write turns into, before it is applied to a stored entry.
export interface ParsedWrite {
    title: string;
    urls: string[];
    fields: MockField[];
    // Only AddEntry applies the behaviour. Both v2 writes apply authentication methods when the DTO sends
    // them (the servers apply the incoming value on UpdateEntry too, which is why Kee must send back the
    // stored value). Absent on an update, the stored value stays.
    behaviour?: WireBehaviour;
    authenticationMethods?: string[];
    // The icon the write sends, or null for none (absent, empty or undecodable).
    icon: IconChoice | null;
    // True for v2 (UpdateEntry seeds the staging entry with the stored icon, so no icon means
    // "unchanged"). False for v1, where UpdateLogin still resets the icon to the default key.
    keepIconWhenAbsent: boolean;
    // The expiry the write sets. Undefined when the member is absent or null, which leaves the
    // stored expiry alone (on update) or means no expiry (on add). "" clears it (never expires), and
    // an ISO 8601 UTC string sets it.
    expiryTime?: string;
}

// The exact form the server accepts for expiryTime: yyyy-MM-ddTHH:mm:ssZ, a real date.
const EXPIRY_WIRE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function expiryFromWire(raw: unknown, acceptsExpiry: boolean): string | undefined {
    if (raw === undefined || raw === null) return undefined;
    // A client that sends the member to a server without the write flag is a bug on the client, so
    // the mock treats it as a refused call.
    if (!acceptsExpiry) {
        throw new WireError("expiryTime sent to a server without KPRPC_FEATURE_ENTRY_EXPIRY_WRITE");
    }
    if (typeof raw !== "string") throw new WireError("expiryTime must be a string");
    if (raw === "") return "";
    const ms = Date.parse(raw);
    const roundTrips = EXPIRY_WIRE.test(raw) && !Number.isNaN(ms) && new Date(ms).toISOString().replace(/\.000Z$/, "Z") === raw;
    if (!roundTrips) throw new WireError(`could not convert ${JSON.stringify(raw)} to a date`);
    return raw;
}

export interface IconChoice {
    iconRefId?: string;
    iconIndex?: string;
}

// ---------- helpers for the wire values ----------

function isRecord(value: unknown): value is Record<string, any> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, what: string): Record<string, any> {
    if (!isRecord(value)) throw new WireError(`${what} must be an object`);
    return value;
}

// Enum members must be name strings. A JSON number cannot be imported (Jayrock).
function enumName<T extends string>(value: unknown, names: readonly T[], what: string): T {
    if (typeof value !== "string" || !(names as readonly string[]).includes(value)) {
        throw new WireError(`could not convert ${JSON.stringify(value)} to ${what}`);
    }
    return value as T;
}

function optionalEnum<T extends string>(value: unknown, names: readonly T[], what: string): T | undefined {
    if (value === undefined || value === null) return undefined;
    return enumName(value, names, what);
}

function optionalString(value: unknown, what: string): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") throw new WireError(`${what} must be a string`);
    return value;
}

function stringList(value: unknown, what: string): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.some(v => typeof v !== "string")) {
        throw new WireError(`${what} must be an array of strings`);
    }
    return [...value];
}

// ---------- matchers ----------

function matcherFromWire(raw: unknown): MockMatcher {
    const m = requireRecord(raw, "matcher config");
    const out: MockMatcher = {};
    if (m.matcherType !== undefined && m.matcherType !== null) {
        out.matcherType = enumName(m.matcherType, MATCHER_TYPE_NAMES, "FieldMatcherType");
    }
    if (m.customMatcher !== undefined && m.customMatcher !== null) {
        const c = requireRecord(m.customMatcher, "customMatcher");
        const logic = optionalEnum(c.matchLogic, MATCHER_LOGIC_NAMES, "MatcherLogic");
        out.customMatcher = {
            ...(logic !== undefined ? { matchLogic: logic } : {}),
            ids: stringList(c.ids, "ids"),
            names: stringList(c.names, "names"),
            types: stringList(c.types, "types"),
            queries: stringList(c.queries, "queries"),
            labels: stringList(c.labels, "labels"),
            autocompleteValues: stringList(c.autocompleteValues, "autocompleteValues"),
            ...(typeof c.minLength === "number" ? { minLength: c.minLength } : {}),
            ...(typeof c.maxLength === "number" ? { maxLength: c.maxLength } : {})
        };
    }
    if (typeof m.weight === "number") out.weight = m.weight;
    const action = optionalEnum(m.actionOnMatch, MATCH_ACTION_NAMES, "MatchAction");
    if (action !== undefined) out.actionOnMatch = action;
    return out;
}

// Matcher configs are stored verbatim, with null elements removed and a null list stored as [].
function matchersFromWire(raw: unknown): MockMatcher[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new WireError("matcherConfigs must be an array");
    return raw.filter(m => m !== null && m !== undefined).map(matcherFromWire);
}

// ---------- fields ----------

function newUuid(): string {
    return randomBytes(16).toString("base64");
}

// Builds one stored field. `previous` is the stored field it replaces, when there is one. Only a
// KeePass UserName or Password can hold a placeholder, so only those compare against it.
function v2FieldFromWire(raw: unknown, previous: MockField | undefined): MockField {
    const f = requireRecord(raw, "field");
    const valuePath = enumName<WireValuePath>(f.valuePath, VALUE_PATH_NAMES, "value path");
    const type = enumName<WireFieldType>(f.type, FIELD_TYPE_NAMES, "FieldTypeEnum");
    const name = optionalString(f.name, "field name");
    const uuid = typeof f.uuid === "string" && f.uuid !== "" ? f.uuid : newUuid();
    if (f.page !== undefined && f.page !== null && typeof f.page !== "number") {
        throw new WireError("field page must be a number");
    }
    // The server stores Math.max(page, 1), so the default page is 1.
    const page = Math.max(typeof f.page === "number" ? f.page : 1, 1);
    const handling = optionalEnum(f.placeholderHandling, PLACEHOLDER_HANDLING_NAMES, "PlaceholderHandling");
    // "Default" is stored as no value at all.
    const placeholderHandling = handling === undefined || handling === "Default" ? null : handling;

    let storedValue: string;
    let resolvedValue: string;
    if (valuePath === "UserName" || valuePath === "Password") {
        // ProtectedString throws on null, so a KeePass string value must be sent as text.
        if (typeof f.value !== "string") throw new WireError(`${valuePath} value must not be null`);
        const keepPlaceholder =
            !!previous &&
            PLACEHOLDER_PATTERN.test(previous.storedValue) &&
            f.value === previous.resolvedValue;
        storedValue = keepPlaceholder ? previous.storedValue : f.value;
        resolvedValue = keepPlaceholder ? previous.resolvedValue : f.value;
    } else {
        // A "." field keeps the raw value it was sent. The resolved text only changes when the raw
        // value does (the server recomputes it from the raw value).
        storedValue = typeof f.value === "string" ? f.value : "";
        resolvedValue =
            previous && previous.storedValue === storedValue ? previous.resolvedValue : storedValue;
    }

    return {
        uuid,
        name,
        valuePath,
        type,
        storedValue,
        resolvedValue,
        page,
        placeholderHandling,
        matcherConfigs: matchersFromWire(f.matcherConfigs)
    };
}

// All fields are replaced by the ones sent (§1.3). The placeholder rule compares against the stored
// UserName or Password of the same role.
function fieldsFromWire(rawFields: unknown, target: MockEntry | undefined): MockField[] {
    if (rawFields === undefined || rawFields === null) return [];
    if (!Array.isArray(rawFields)) throw new WireError("fields must be an array");
    return rawFields.map(raw => {
        const role = isRecord(raw) ? raw.valuePath : undefined;
        const previous = target?.fields.find(
            f => f.valuePath === role && (role !== "." || f.uuid === (raw as any).uuid)
        );
        return v2FieldFromWire(raw, previous);
    });
}

// ---------- icons ----------

// Resolves the icon a write sends. A base64 icon is matched against the database's custom icons (the
// server deduplicates them) and otherwise added. A refId must already exist in the database.
function iconFromWire(raw: unknown, db: MockDatabase): IconChoice | null {
    if (raw === undefined || raw === null) return null;
    const icon = requireRecord(raw, "icon");
    if (typeof icon.index === "string") return { iconIndex: icon.index };
    if (typeof icon.refId === "string") {
        if (!db.customIcons.some(i => i.refId === icon.refId)) {
            throw new WireError(`unknown icon refId ${icon.refId}`);
        }
        return { iconRefId: icon.refId };
    }
    if (typeof icon.base64 === "string" && icon.base64 !== "") {
        return { iconRefId: customIconRefFor(db, icon.base64) };
    }
    return null;
}

function customIconRefFor(db: MockDatabase, base64: string): string {
    const existing = db.customIcons.find((i: MockCustomIcon) => i.base64 === base64);
    if (existing) return existing.refId;
    const refId = randomBytes(2).toString("hex").toUpperCase();
    db.customIcons.push({ refId, base64 });
    return refId;
}

// ---------- entry level ----------

function mergeUrls(existing: string[], incoming: string[], urlMergeMode: number): string[] {
    // Mode 5 replaces the URLs (KPRPC_FEATURE_ENTRY_URL_REPLACEMENT). Any other mode merges them.
    if (urlMergeMode === 5) return [...incoming];
    const out = [...existing];
    for (const url of incoming) if (!out.includes(url)) out.push(url);
    return out;
}

export function parseV2Write(
    raw: unknown,
    db: MockDatabase,
    target: MockEntry | undefined,
    isAdd: boolean,
    options: { acceptsExpiry: boolean } = { acceptsExpiry: false }
): ParsedWrite {
    const dto = requireRecord(raw, "entry");
    // Enum members are checked even when they are ignored, because a non-name value fails to
    // deserialise before the server looks at what it means.
    const behaviour = optionalEnum(dto.behaviour, BEHAVIOUR_NAMES, "EntryAutomationBehaviour");
    if (dto.title !== undefined && dto.title !== null && typeof dto.title !== "string") {
        throw new WireError("title must be a string");
    }
    const fields = fieldsFromWire(dto.fields, target);
    const icon = iconFromWire(dto.icon, db);
    const parsed: ParsedWrite = {
        title: typeof dto.title === "string" ? dto.title : "",
        urls: stringList(dto.urls, "urls"),
        fields,
        icon,
        keepIconWhenAbsent: true,
        expiryTime: expiryFromWire(dto.expiryTime, options.acceptsExpiry)
    };
    if (dto.authenticationMethods) {
        parsed.authenticationMethods = stringList(dto.authenticationMethods, "authenticationMethods");
    } else if (isAdd) {
        parsed.authenticationMethods = ["password"];
    }
    if (isAdd) {
        parsed.behaviour = behaviour ?? "Default";
    }
    return parsed;
}

export function parseV1Write(raw: unknown, db: MockDatabase, target: MockEntry | undefined): ParsedWrite {
    const dto = requireRecord(raw, "entry");
    const flags = {
        alwaysAutoFill: !!dto.alwaysAutoFill,
        alwaysAutoSubmit: !!dto.alwaysAutoSubmit,
        neverAutoFill: !!dto.neverAutoFill,
        neverAutoSubmit: !!dto.neverAutoSubmit
    };
    const list = dto.formFieldList ?? [];
    if (!Array.isArray(list)) throw new WireError("formFieldList must be an array");
    const fields = list.map((item: unknown) => v1FieldFromWire(item, target));
    // An empty icon resets the stored icon to the default key on the v1 path: setPwEntryFromEntry only
    // applies a non-empty IconImageData, then UpdateLogin's MergeEntries copies the defaults over.
    const iconBase64 = typeof dto.iconImageData === "string" ? dto.iconImageData : "";
    return {
        title: typeof dto.title === "string" ? dto.title : "",
        urls: stringList(dto.uRLs, "uRLs"),
        fields,
        behaviour: v1BehaviourFor(flags),
        icon: iconBase64 ? { iconRefId: customIconRefFor(db, iconBase64) } : null,
        keepIconWhenAbsent: false
    };
}

// A v1 field. As in KeePassRPCService.DTOV1.cs, the type decides the role: FFTusername is KeePass's
// UserName, FFTpassword is its Password, and everything else is a "." field named by displayName
// (or name). The legacy display names only matter when the server reads an entry back.
function v1FieldFromWire(raw: unknown, target: MockEntry | undefined): MockField {
    const f = requireRecord(raw, "formFieldList item");
    const displayName = optionalString(f.displayName, "displayName") ?? "";
    const name = optionalString(f.name, "name") ?? "";
    const type = enumName(f.type, V1_FIELD_TYPE_NAMES, "FormFieldTypeDTO");
    const value = typeof f.value === "string" ? f.value : "";
    const ids = typeof f.id === "string" && f.id ? [f.id] : [];
    const names = name ? [name] : [];
    const page = Math.max(typeof f.page === "number" ? f.page : 1, 1);

    let valuePath: WireValuePath = ".";
    let fieldType: WireFieldType = "Text";
    let storedName: string | null = displayName || name;
    if (type === "FFTusername") {
        valuePath = "UserName";
        storedName = null;
    } else if (type === "FFTpassword") {
        valuePath = "Password";
        fieldType = "Password";
        storedName = null;
    } else if (type === "FFTcheckbox") {
        fieldType = "Toggle";
    } else if (type === "FFTradio" || type === "FFTselect") {
        fieldType = "Existing";
    }

    const previous = target?.fields.find(
        x => x.valuePath === valuePath && (valuePath !== "." || x.name === storedName)
    );
    const keep = !!previous && previous.storedValue === value;
    const isDefault = valuePath === "UserName" || valuePath === "Password";
    const matcher: MockMatcher =
        ids.length || names.length || !isDefault
            ? {
                  matcherType: "Custom",
                  customMatcher: {
                      ids,
                      names,
                      types: [],
                      queries: [],
                      labels: [],
                      autocompleteValues: []
                  }
              }
            : { matcherType: valuePath === "UserName" ? "UsernameDefaultHeuristic" : "PasswordDefaultHeuristic" };

    return {
        uuid: newUuid(),
        name: storedName,
        valuePath,
        type: fieldType,
        storedValue: value,
        resolvedValue: keep ? previous.resolvedValue : value,
        page,
        placeholderHandling: null,
        matcherConfigs: [matcher]
    };
}

// Applies a parsed write to a stored entry (UpdateEntry) or builds the new entry (AddEntry).
export function applyWrite(
    parsed: ParsedWrite,
    target: MockEntry | undefined,
    add: { uniqueID: string; dbFileName: string } | null,
    urlMergeMode: number
): MockEntry {
    const base: MockEntry =
        target ??
        ({
            uniqueID: add!.uniqueID,
            title: "",
            urls: [],
            behaviour: "Default",
            fields: [],
            dbFileName: add!.dbFileName
        } as MockEntry);

    // Behaviour and authentication methods are only set when the parser supplies them: the behaviour on
    // AddEntry (v2) and the v1 flags on both paths, and the authentication methods on any v2 write that
    // sends them. A v2 UpdateEntry with no methods keeps the stored values.
    if (parsed.behaviour !== undefined) base.behaviour = parsed.behaviour;
    if (parsed.authenticationMethods !== undefined) base.authenticationMethods = parsed.authenticationMethods;
    base.title = parsed.title;
    base.urls = mergeUrls(target ? target.urls : [], parsed.urls, urlMergeMode);
    base.fields = parsed.fields;
    // Absent: the stored expiry stays. "": the expiry is cleared. An ISO string: it is set.
    if (parsed.expiryTime !== undefined) {
        base.expiryTime = parsed.expiryTime === "" ? undefined : parsed.expiryTime;
    }
    // A v2 update with no usable icon keeps the stored one. Everything else replaces it, which for
    // an add or a v1 update with no icon means the default key.
    if (parsed.icon || !(target && parsed.keepIconWhenAbsent)) {
        base.iconRefId = parsed.icon?.iconRefId;
        base.iconIndex = parsed.icon?.iconIndex;
        base.iconBase64 = undefined;
    }
    return base;
}
