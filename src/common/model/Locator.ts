import { FieldMatcherConfig, FieldMatcherType } from "./KPRPCDTOs";

export class Locator {
    // HTML id attribute
    id: string;

    // HTML name attribute
    name: string;

    // HTML input type
    type: string;

    // HTML DOM select query
    query?: string;

    // Visible and accessibility labels
    labels?: string[];

    // Any autocomplete values we found, or require, in the DOM
    autocompleteValues?: string[];

    constructor(locator: Partial<Locator>) {
        this.id = locator.id || "";
        this.name = locator.name || "";
        this.type = locator.type || "";
        this.query = locator.query;
        this.labels = locator.labels;
        this.autocompleteValues = locator.autocompleteValues;
    }

    // Structural equality that does not rely on prototype methods, so it works on JSON copies.
    // A missing list and an empty list are treated as equal.
    static equals(a: Locator, b: Locator) {
        return a.id === b.id
            && a.name === b.name
            && a.type === b.type
            && (a.query ?? "") === (b.query ?? "")
            && sameStrings(a.labels, b.labels)
            && sameStrings(a.autocompleteValues, b.autocompleteValues);
    }

    static fromFieldMatcherConfig(fmc: FieldMatcherConfig) {
        if (fmc.matcherType === FieldMatcherType.UsernameDefaultHeuristic) {
            return new Locator({
                id: "",
                name: "",
                type: "text"
            });
        }
        if (fmc.matcherType === FieldMatcherType.PasswordDefaultHeuristic) {
            return new Locator({
                id: "",
                name: "",
                type: "password"
            });
        }
        // A Custom config without a customMatcher gives an empty locator rather than throwing.
        // ids, names and types keep only their first value. Kee writes one value and KeePass's field
        // editor edits only the first, so the rest are not modelled. queries, labels and
        // autocompleteValues are mapped in full (T2.2). matchLogic, weight, actionOnMatch and
        // min/maxLength are not used for matching, so they are not mapped.
        return new Locator({
            id: fmc.customMatcher?.ids?.[0] ?? "",
            name: fmc.customMatcher?.names?.[0] ?? "",
            type: fmc.customMatcher?.types?.[0] ?? "",
            query: fmc.customMatcher?.queries?.[0] || undefined,
            labels: fmc.customMatcher?.labels,
            autocompleteValues: fmc.customMatcher?.autocompleteValues
        });
    }

    //TODO:5: Things like MaxLength that can be used to both help identify the field and generate new values/passwords
}

function sameStrings(a: string[] | undefined, b: string[] | undefined) {
    const left = a ?? [];
    const right = b ?? [];
    return left.length === right.length && left.every((s, i) => s === right[i]);
}
