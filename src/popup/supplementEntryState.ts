import { SaveState } from "../common/SaveState";
import { Entry } from "../common/model/Entry";
import {
    DEFAULT_PASSWORD_FIELD_NAME,
    DEFAULT_USERNAME_FIELD_NAME,
    Field
} from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { reconcileFieldLists } from "./reconcileFieldLists";

// KeePassRPC leaves empty fields out of the entry it sends, so an entry without a password or
// username has no such field to edit. Returns a copy with the missing standard fields added as
// empty fields, username first and password second. The input is not mutated.
export function withStandardFields(fields: Field[]): Field[] {
    const result = [...fields];
    const isUsername = (f: Field) => f.type === "text" && f.name === DEFAULT_USERNAME_FIELD_NAME;
    if (!result.some(isUsername)) {
        result.unshift(
            new Field({
                name: DEFAULT_USERNAME_FIELD_NAME,
                type: "text",
                value: "",
                locators: [new Locator({ type: "text" })]
            })
        );
    }
    if (!result.some(f => f.type === "password")) {
        const usernameIndex = result.findIndex(isUsername);
        result.splice(
            usernameIndex + 1,
            0,
            new Field({
                name: DEFAULT_PASSWORD_FIELD_NAME,
                type: "password",
                value: "",
                locators: [new Locator({ type: "password" })]
            })
        );
    }
    return result;
}

export interface SupplementOptions {
    // Whether the submitted sign-in steps are kept on the entry's fields. Only a new entry takes them.
    // The v1 writer ignores step, so no session check is needed here.
    keepSubmittedSteps?: boolean;
}

export function supplementEntryState(
    entry: Entry,
    saveState: SaveState,
    urls?: string[],
    options: SupplementOptions = {}
) {
    const sd = saveState.submittedData;
    const submittedFields = sd ? sd.fields : [];
    const newFields = reconcileFieldLists(
        withStandardFields(JSON.parse(JSON.stringify(entry.fields))),
        submittedFields,
        { keepSubmittedSteps: options.keepSubmittedSteps === true }
    );
    // The fields are always taken from the reconciled list, so the added standard fields also reach
    // an entry that has no submitted data (editing an existing entry without a new form submission).
    const overwriteWithSubmittedData = (sd
        ? {
              URLs: [sd.url],
              fields: newFields,
              title: sd.title
          }
        : { fields: newFields }) as Entry;
    const overwriteWithURLs = (urls
        ? {
              URLs: urls
          }
        : {}) as Entry;
    return Object.assign({}, entry, overwriteWithSubmittedData, overwriteWithURLs);
}

// For an EXISTING entry the submitted page title (document.title, often "Sign in · Site") must not
// rename the entry, so keep its current title. If the existing entry has no title, fall back to the
// submitted page title so the entry is not left unnamed. Inputs are not mutated.
export function supplementExistingEntry(entry: Entry, saveState: SaveState, urls?: string[]) {
    const supplemented = supplementEntryState(entry, saveState, urls);
    return {
        ...supplemented,
        title: entry.title ? entry.title : supplemented.title
    } as Entry;
}
