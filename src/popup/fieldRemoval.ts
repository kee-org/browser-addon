import { Field } from "../common/model/Field";

// Remove-with-undo in the entry editor (J(b)). Clicking remove only marks a field. The marked
// fields are dropped when the user saves, and undoing the mark restores the field in place.

// The username and password are the first text and the first password field, as Entry.getUsernameField
// and Entry.getPasswordField define them. They cannot be removed.
export function isRemovableField(fields: Field[], field: Pick<Field, "uuid">): boolean {
    const username = fields.find(f => f.type === "text");
    const password = fields.find(f => f.type === "password");
    if (username && username.uuid === field.uuid) return false;
    if (password && password.uuid === field.uuid) return false;
    return true;
}

// Returns the fields with the field `uuid` marked or unmarked. Order and values are unchanged. A
// protected field cannot be marked, so the list is returned as it is.
export function markFieldForRemoval(fields: Field[], uuid: string, marked: boolean): Field[] {
    return fields.map(f => {
        if (f.uuid !== uuid) return f;
        if (marked && !isRemovableField(fields, f)) return f;
        return new Field({ ...f, markedForRemoval: marked ? true : undefined });
    });
}

export function hasMarkedFields(fields: Field[]): boolean {
    return fields.some(f => f.markedForRemoval && isRemovableField(fields, f));
}

// The fields left once every marked, removable field is dropped.
export function removeMarkedFields(fields: Field[]): Field[] {
    return fields.filter(f => !(f.markedForRemoval && isRemovableField(fields, f)));
}
