import { reactive } from "vue";
import type { Entry } from "../common/model/Entry";

// Full details for entries listed in the "Possible matches for this site" section. Those entries are
// not in the search results, so updateSearchResultWithFullDetails cannot store their details.
// Filled from the same findMatchesResult messages, keyed by entry uuid.
const detailsByUuid = reactive(new Map<string, Entry>());

export function deliverSiteEntryDetails(entries: Entry[] | undefined) {
    for (const entry of entries ?? []) {
        if (entry?.uuid) detailsByUuid.set(entry.uuid, entry);
    }
}

export function siteEntryDetails(uuid: string): Entry | undefined {
    return detailsByUuid.get(uuid);
}
