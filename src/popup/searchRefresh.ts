// Whether the popup must run its search again because the databases it searches have changed.
// With no search term there is nothing to recompute.
export function searchNeedsRerun(term: string | null | undefined): boolean {
    return typeof term === "string" && term.length > 0;
}

// Whether an expanded search result still has to fetch its full details. A recomputed result
// arrives as a new summary without details, so an entry that stays expanded asks again.
export function expandedNeedsDetails(expanded: boolean, fullDetails: unknown): boolean {
    return expanded && !fullDetails;
}
