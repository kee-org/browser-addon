import { Entry } from "../common/model/Entry";

// Kee never fills an entry that holds only a passkey (authenticationMethods is exactly ["passkey"]).
// Every path that hands entries to a page, to the popup's matched list or the field icon, or to HTTP
// auth goes through this filter. Search does not: passkey-only entries stay findable there.
// No kee import here, so the rule can be tested on its own.
export function withoutPasskeyOnly<T extends { authenticationMethods?: string[] }>(
    entries: T[] | null | undefined
): T[] {
    if (!entries) return [];
    return entries.filter(entry => !Entry.isPasskeyOnly(entry));
}
