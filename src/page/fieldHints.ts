import type { Field } from "../common/model/Field";
import type { MatchedField } from "./MatchedField";

// Field hints: a page whose login form has no password field (for example a form that only asks
// for a customer number) is normally skipped. When an entry that matches the page's URL has a field
// with the same id or name as one of the form's fields, the form is treated as a login form. Only
// the fields whose id or name match are filled, and the form is never submitted automatically.
//
// The page only learns the ids and names of matching entries. It never receives values, titles or
// uuids. The background answers only while a database is open.

function nonEmpty(value: string | null | undefined): value is string {
    return typeof value === "string" && value !== "";
}

// The fields of a form whose id or name is one of the given names.
export function formFieldsMatchingHints(
    fields: MatchedField[],
    names: ReadonlySet<string>
): MatchedField[] {
    return fields.filter(f => {
        const locator = f?.field?.locators?.[0];
        if (!locator) return false;
        return (
            (nonEmpty(locator.id) && names.has(locator.id)) ||
            (nonEmpty(locator.name) && names.has(locator.name))
        );
    });
}

// True when the form field and the entry field share a non-empty id or a non-empty name. The
// comparison is exact and case-sensitive, as in the field match score.
export function locatorMatches(formField: Field, dataField: Field): boolean {
    const formLocator = formField?.locators?.[0];
    const dataLocator = dataField?.locators?.[0];
    if (!formLocator || !dataLocator) return false;
    return (
        (nonEmpty(formLocator.id) && formLocator.id === dataLocator.id) ||
        (nonEmpty(formLocator.name) && formLocator.name === dataLocator.name)
    );
}

// Whether a form field can carry a field hint request: a text field with an id or a name.
export function isHintableField(f: MatchedField): boolean {
    const locator = f?.field?.locators?.[0];
    return f?.field?.type === "text" && (nonEmpty(locator?.id) || nonEmpty(locator?.name));
}
