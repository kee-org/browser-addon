import { utils } from "../utils";
import { Locator } from "./Locator";
import { FieldDto, FieldDto2, FieldMatcherConfig, FieldMatcherType, FieldTypeEnum, FormFieldTypeDTO, PlaceholderHandling } from "./KPRPCDTOs";

export type FieldType = "password" | "text" | "existing" | "boolean" | "otp" | "some-chars";

// Canonical names for the default username and password fields. Display code translates these;
// the legacy KeePassRPC v1 names are only used at the v1 wire boundary (see fromKPRPCFieldDTO).
export const DEFAULT_USERNAME_FIELD_NAME = "Username";
export const DEFAULT_PASSWORD_FIELD_NAME = "Password";
const LEGACY_USERNAME_FIELD_NAME = "KeePass username";
const LEGACY_PASSWORD_FIELD_NAME = "KeePass password";

// The parts of a v2 server field that Kee does not model (T2.1). Plain data only, so it survives
// JSON round trips. An update replaces every field on the server, so Field.toKPRPCFieldDTO2 writes
// this back whether or not the field was edited. The one exception is a field whose role has changed
// (the stored valuePath no longer matches). Its stored data is then dropped.
export interface KprpcV2FieldData {
    // The valuePath the server sent: "UserName", "Password" or "."
    valuePath: string;
    // The raw stored value. Only "." fields have one; UserName and Password fields carry only resolvedValue.
    value?: string;
    page: number;
    placeholderHandling?: PlaceholderHandling;
    matcherConfigs: FieldMatcherConfig[];
}

export class Field {
    // Unique ID that we can use to help UI operations and identification when there is no known name for this field.
    // Also may be useful in future for multiple-page reconfiguration or per-browser field configuration overrides?
    readonly uuid: string;

    // visual identifier for the field. May be specified by the user or inferred from
    // either default Entry data (username/password/OTP) or form field label or name attribute
    readonly name: string;

    // The value we'll fill into the form.
    // For existing determines which option to activate.
    // For boolean determines whether to activate or deactivate (to ignore, delete the field record)
    // For OTP, need to work out whether we will have to transfer the secrets and recalculate in the browser or just treat as standard value
    readonly value: string;

    // The KDBX field name - "." when value is stored within the KPRPC configuration
    //readonly valuePath: string;

    // type of data this field represents. There's no 100% way to match this to the type of HTML form element but it's often logical.
    // E.g. password goes into password fields unless user explicitly re-configures that; existing would typically match something
    // like a radio button or select option already present on the HTML form; boolean would match a checkbox.
    readonly type: FieldType;

    // How we can find the correct target in the HTML.
    readonly locators: Locator[];

    // tracks the most recent value we want to reset to in cases where the user has that possibility
    readonly resetValue: string;

    // Server data from a v2 read that Kee does not otherwise model. Only fromKPRPCFieldDTO2 sets it.
    // Never sent to a v1 server (see toKPRPCFieldDTO), which has nowhere to put it.
    readonly kprpcV2?: KprpcV2FieldData;

    // The sign-in step this field belongs to. Read from the server's per-field page on a v2 read, and
    // undefined when the server did not say. A step of 0 or less, or one that is not a whole number,
    // counts as unassigned (see Entry.stepGroups). Set by Kee when it saves a multi-step sign-in.
    readonly step?: number;

    // Set in the entry editor when the user has clicked remove but not yet saved. The field is
    // dropped on save and kept if the mark is undone. Travels with the edit state (saveState), so
    // it survives a popup reopen. Never sent to a server: the save path drops marked fields first.
    readonly markedForRemoval?: boolean;

    constructor(field: Partial<Field>) {
        this.name = field.name || "";
        this.value = field.value || "";
   //     this.valuePath = field.valuePath || ".";
        this.resetValue = field.resetValue || "";
        this.uuid = field.uuid || utils.newGUIDBase64();
        this.type = field.type || "text";
        this.locators = field.locators || [];
        this.kprpcV2 = field.kprpcV2;
        this.step = field.step;
        this.markedForRemoval = field.markedForRemoval;
    }

    private static getDisplayValueInternal(
        field: Field,
        revealPasswords: boolean,
        replacementIfProtected: string
    ) {
        if (field.type === "boolean") {
            return field.value === "KEEFOX_CHECKED_FLAG_TRUE" ? $STR("enabled") : $STR("disabled");
        } else {
            return field.type === "password" && !revealPasswords
                ? replacementIfProtected
                : field.value;
        }
    }

    static getDisplayValue(field: Field, revealPasswords: boolean) {
        return Field.getDisplayValueInternal(
            field,
            revealPasswords,
            "*".repeat(field.value.length)
        );
    }

    static getDisplayName(field: Field) {
        if (field.name === DEFAULT_USERNAME_FIELD_NAME) {
            return $STR("username");
        } else if (field.name === DEFAULT_PASSWORD_FIELD_NAME) {
            return $STR("password");
        } else {
            return field.name ? field.name : "[ " + $STR("no_name") + " ]";
        }
    }

    static getDisplayTooltip(field: Field, revealPasswords: boolean) {
        return (
            Field.getDisplayName(field) +
            ": " +
            Field.getDisplayValueInternal(field, revealPasswords, $STR("click_to_reveal_hide"))
        );
    }

    static typeFromDOMtype(domType: string): FieldType {
        // We can't know every type that may exist in future so assume:
        // 1. unknown types must be text
        // 2. we won't be asked to handle types for irrelevant elements such as buttons
        switch (domType) {
            case "password":
                return "password";
            case "radio":
                return "existing";
            case "checkbox":
                return "boolean";
            case "select-one":
                return "existing";
            default:
                return "text";
        }
    }

    static typeEnumFromDOMtype(domType: string): FieldTypeEnum {
        // We can't know every type that may exist in future so assume:
        // 1. unknown types must be text
        // 2. we won't be asked to handle types for irrelevant elements such as buttons
        switch (domType) {
            case "password":
                return FieldTypeEnum.Password;
            case "radio":
                return FieldTypeEnum.Existing;
            case "checkbox":
                return FieldTypeEnum.Toggle;
            case "select-one":
                return FieldTypeEnum.Existing;
            default:
                return FieldTypeEnum.Text;
        }
    }
    // By convention the first non-password item will be the username and the password will be either 1st or 2nd in the list
    static combineDomFieldLists(usernameIndex: number, otherFields: Field[], passwords: Field[]) {
        const fields: Field[] = [];
        if (usernameIndex >= 0 && otherFields[usernameIndex]) {
            fields.push(otherFields[usernameIndex]);
        }
        passwords.forEach(f => {
            fields.push(f);
        });
        otherFields.forEach((f, index) => {
            if (index !== usernameIndex) {
                fields.push(f);
            }
        });
        return fields;
    }

    static fromDOM(element: any, domType: string, value: string) {
        const { labels, descriptions } = collectLabelTexts(element);
        return new Field({
            uuid: utils.newGUIDBase64(),
            // Description text is only a fallback display name, never a stored label (T2.2).
            name: labels?.length ? labels[0] : (descriptions[0] ?? element.name),
            locators: [
                new Locator({
                    name: element.name,
                    id: element.id,
                    type: domType,
                    labels,
                    autocompleteValues: collectAutocompleteValues(element)
                })
            ],
            value,
            type: Field.typeFromDOMtype(domType)
        });
    }

    static fromKPRPCFieldDTO(f: FieldDto) {
        let type: FieldType = "text";
        let locatorType = "text";

        switch (f.type) {
            case FormFieldTypeDTO.password:
                type = "password";
                locatorType = "password";
                break;
            case FormFieldTypeDTO.radio:
                type = "existing";
                locatorType = "radio";
                break;
            case FormFieldTypeDTO.checkbox:
                type = "boolean";
                locatorType = "checkbox";
                break;
            case FormFieldTypeDTO.select:
                type = "existing";
                locatorType = "select";
                break;
            case FormFieldTypeDTO.username:
                type = "text";
                locatorType = "text";
                break;
            case FormFieldTypeDTO.text:
                type = "text";
                locatorType = "text";
                break;
        }

        return new Field({
            name: fromLegacyFieldName(f.displayName || f.name),
            uuid: utils.newGUIDBase64(),
            value: f.value,
            resetValue: f.value,
            type: type,
            locators: [
                new Locator({
                    id: f.id,
                    name: f.name,
                    type: locatorType
                })
            ]
        });
    }

    static fromKPRPCFieldDTO2(f: FieldDto2) {
        // KeePass's own UserName and Password fields may have a null or empty name (P2 sends null).
        let displayName = f.name;
        if (f.type == FieldTypeEnum.Password && f.valuePath == "Password") {
            displayName = f.name || DEFAULT_PASSWORD_FIELD_NAME;
        }
        else if (f.type == FieldTypeEnum.Text && f.valuePath == "UserName") {
            displayName = f.name || DEFAULT_USERNAME_FIELD_NAME;
        }
        // Keep every matcher the server sent (T2.1). An empty or missing list gets the default for the type.
        const matcherConfigs = f.matcherConfigs?.length ? f.matcherConfigs : [FieldMatcherConfig.defaultForType(f.type)];
        return new Field({
            name: displayName || f.uuid,
            uuid: f.uuid,
            value: f.resolvedValue,
            resetValue: f.resolvedValue,
            type: fieldTypeEnumToFieldType(f.type),
            locators: [
                Locator.fromFieldMatcherConfig(matcherConfigs[0])
            ],
            step: typeof f.page === "number" ? f.page : undefined,
            kprpcV2: {
                valuePath: f.valuePath,
                value: f.value,
                page: f.page ?? 1,
                placeholderHandling: f.placeholderHandling,
                matcherConfigs
            }
        });
    }

    static toKPRPCFieldDTO(f: Field, isUsername: boolean) {
        let fft: FormFieldTypeDTO;

        switch (f.locators[0].type) {
            case "password":
                fft = FormFieldTypeDTO.password;
                break;
            case "radio":
                fft = FormFieldTypeDTO.radio;
                break;
            case "checkbox":
                fft = FormFieldTypeDTO.checkbox;
                break;
            case "select-one":
                fft = FormFieldTypeDTO.select;
                break;
            default:
                fft = isUsername ? FormFieldTypeDTO.username : FormFieldTypeDTO.text;
                break;
        }

        return {
            displayName: toLegacyFieldName(f.name),
            id: f.locators[0].id,
            name: f.locators[0].name,
            type: fft,
            value: f.value,
            page: -1
        } as FieldDto;
    }

    static toKPRPCFieldDTO2(f: Field, role: "username" | "password" | "other") {
        const isUsername = role === "username";

        let valuePath = ".";
        let defaultMatcherType;
        if (isUsername) {
            valuePath = "UserName";
            defaultMatcherType = FieldMatcherType.UsernameDefaultHeuristic;
        } else if (role === "password") {
            valuePath = "Password";
            defaultMatcherType = FieldMatcherType.PasswordDefaultHeuristic;
        }

        const mc = FieldMatcherConfig.fromLocator(f.locators[0], defaultMatcherType);

        // P2: KeePass's own UserName and Password fields carry no name (KeePass's field editor
        // sets it to null too). Sending the page label instead would show that text in place of
        // the translated default.
        const hasDefaultName = role === "username" || role === "password";

        // T2.1: the server data Kee does not model is written back, so an update does not reset it.
        // The stored valuePath must match the role computed above. If it does not (e.g. the username
        // was removed and this "." field is now the username), the role-derived valuePath wins, so
        // a value is never written to the wrong KeePass property. Such a field is built from the
        // model and carries no stored data. This is the only case where stored data is dropped on
        // purpose. Otherwise the stored data is kept whether or not the field was edited:
        // - page and placeholderHandling: Kee never edits them, so they are always sent as stored.
        // - matcherConfigs: kept verbatim while the locator is the one the first stored matcher
        //   describes. If the locator changed (a DOM rescan, or the user edited it), the modelled
        //   members come from the new locator and the rest is kept (see FieldMatcherConfig.mergeModelled).
        // - raw "." value: the stored value is sent only while the value is unmodified. Once the user
        //   types a new value, that value replaces the placeholder on purpose.
        const stored = f.kprpcV2;
        const sameRole = !!stored && stored.valuePath === valuePath;
        // A stored field whose role changed is built from the model, so its stored step is not written
        // either (the same rule as its other stored data). A field with no stored data keeps its step.
        const roleChanged = !!stored && !sameRole;
        const keptStep = !roleChanged && Number.isInteger(f.step) && f.step > 0 ? f.step : undefined;
        const storedMatchers = sameRole ? stored.matcherConfigs ?? [] : [];

        let matcherConfigs: FieldMatcherConfig[] = [mc];
        if (storedMatchers.length > 0) {
            const storedFirst = storedMatchers[0];
            matcherConfigs = Locator.equals(f.locators[0], Locator.fromFieldMatcherConfig(storedFirst))
                ? storedMatchers
                : [FieldMatcherConfig.mergeModelled(storedFirst, mc), ...storedMatchers.slice(1)];
        }

        // The raw value only exists for "." fields. UserName and Password send resolvedValue, and the
        // server keeps a stored placeholder when it gets its resolved text back.
        let value = hasDefaultName ? (f.value ?? "") : f.value;
        if (sameRole && !hasDefaultName && f.value === f.resetValue && stored.value !== undefined) {
            value = stored.value;
        }

        return {
            // Label text taken from the page carries the whitespace of the markup (e.g. "Password "),
            // so trim it here. This is done only on the v2 write: the v1 writer deliberately sends
            // names exactly as the released add-on does.
            name: hasDefaultName ? null : f.name?.trim(),
            type: fieldTypeToFieldTypeEnum(f.type),
            // The server needs a string for the UserName and Password values (§1.3), so never send null.
            value: value,
            uuid: f.uuid || utils.newGUIDBase64(),
            matcherConfigs,
            valuePath: valuePath,
            // A positive whole step is the page. Otherwise an unchanged field keeps the page the server
            // sent, and any other field is on page 1. The v1 converter still sends -1.
            page: keptStep ?? (sameRole ? stored.page ?? 1 : 1),
            placeholderHandling: sameRole ? stored.placeholderHandling : undefined
        } as FieldDto2;
    }
}

// Visible labels and aria-describedby texts of a DOM element. Descriptions are usually help or error
// text (e.g. "Must be at least 8 characters"), so they are returned separately and never stored as
// labels (T2.2). Callers that use them for username detection check both lists.
// ids in aria-labelledby and aria-describedby are looked up in the element's own tree, which is a
// shadow root for a control inside one.
function elementById(element: Element, id: string): HTMLElement | null {
    return (element.getRootNode() as Document).getElementById?.(id) ?? null;
}

export function collectLabelTexts(element: HTMLInputElement | HTMLSelectElement) {
    const labels: string[] = [];
    const labelsCount = element.labels?.length || 0;
    for (let i = 0; i < labelsCount; i++) {
        const label = element.labels[i];
        if (label?.innerText) labels.push(label.innerText);
    }
    const ariaLabel = element.getAttribute("aria-label")?.toLowerCase();
    if (ariaLabel) labels.push(ariaLabel);
    element
        .getAttribute("aria-labelledby")
        ?.trim()
        .split(" ")
        .forEach(id => {
            const labelElement = id ? elementById(element, id) : null;
            if (labelElement?.innerText) labels.push(labelElement.innerText);
        });
    const descriptions: string[] = [];
    element
        .getAttribute("aria-describedby")
        ?.trim()
        .split(" ")
        .forEach(id => {
            const descriptionElement = id ? elementById(element, id) : null;
            if (descriptionElement?.innerText) descriptions.push(descriptionElement.innerText);
        });
    return { labels: labels.length ? labels : undefined, descriptions };
}

function collectAutocompleteValues(element: HTMLInputElement | HTMLSelectElement) {
    const values: string[] = [];
    element.attributes["autocomplete"]?.value
        ?.trim()
        .split(" ")
        .forEach(v => {
            if (v) values.push(v.toLowerCase());
        });
    return values.length ? values : undefined;
}
// v1 boundary: KeePassRPC v1 and Kee Vault store the default names as the legacy English strings.
function fromLegacyFieldName(name: string) {
    if (name === LEGACY_USERNAME_FIELD_NAME) return DEFAULT_USERNAME_FIELD_NAME;
    if (name === LEGACY_PASSWORD_FIELD_NAME) return DEFAULT_PASSWORD_FIELD_NAME;
    return name;
}
function toLegacyFieldName(name: string) {
    if (name === DEFAULT_USERNAME_FIELD_NAME) return LEGACY_USERNAME_FIELD_NAME;
    if (name === DEFAULT_PASSWORD_FIELD_NAME) return LEGACY_PASSWORD_FIELD_NAME;
    return name;
}
function fieldTypeEnumToFieldType(type: FieldTypeEnum): FieldType {
    switch (type) {
        case FieldTypeEnum.Existing: return "existing";
        case FieldTypeEnum.Otp: return "otp";
        case FieldTypeEnum.Password: return "password";
        case FieldTypeEnum.SomeChars: return "some-chars";
        case FieldTypeEnum.Text: return "text";
        case FieldTypeEnum.Toggle: return "boolean";
    }
}
function fieldTypeToFieldTypeEnum(type: FieldType): FieldTypeEnum {
    switch (type) {
        case "boolean": return FieldTypeEnum.Toggle;
        case "existing": return FieldTypeEnum.Existing;
        case "otp": return FieldTypeEnum.Otp;
        case "password": return FieldTypeEnum.Password;
        case "some-chars": return FieldTypeEnum.SomeChars;
        case "text": return FieldTypeEnum.Text;
    }
}
export function fieldTypeEnumToDOMTypeEstimate(type: FieldTypeEnum): string {
    // We should only need to do this as a defence against bugs elsewhere or perhaps if
    // someone uses an out of date version of some KPRPC software during the switch to V2 config
    switch (type) {
        case FieldTypeEnum.Existing: return "radio";
        case FieldTypeEnum.Password: return "password";
        case FieldTypeEnum.Toggle: return "checkbox";
        default: return "text";
    }
}

