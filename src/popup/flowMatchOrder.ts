// Moves the entries that an earlier step of the current sign-in chose to the front. Relative order
// is kept within each group, so the existing ranking still applies to everything else.
export function flowMatchesFirst<T extends { isFlowMatch?: boolean }>(entries: T[]): T[] {
    const flowMatches = entries.filter(e => e.isFlowMatch === true);
    const others = entries.filter(e => e.isFlowMatch !== true);
    return flowMatches.concat(others);
}
