import { SearchConfig } from "./model/SearchConfig";
import { EntrySummary } from "./model/EntrySummary";
import { resolveConfig, tokenise, calculateMatchScore } from "./SearchUtils";
import { ExpiredEntriesMode, isHiddenByExpiry } from "./expiry";

export class SearcherMatchedOnly {
    private searchConfig: SearchConfig;
    // Expired entries are left out in "hide" mode. The default ("remind") keeps them all.
    constructor(matchedEntrySummaries: EntrySummary[], expiredEntriesMode?: ExpiredEntriesMode) {
        this.searchConfig = resolveConfig({ version: 1 });
        const now = Date.now();
        this.matchedEntrySummaries = matchedEntrySummaries?.filter(
            e => !isHiddenByExpiry(e, expiredEntriesMode, now)
        );
    }
    private matchedEntrySummaries: EntrySummary[];

    private filterExistingResults(entrySummaries: EntrySummary[], keywords: string[]) {
        return entrySummaries.filter(entrySummary =>
            calculateMatchScore(entrySummary, keywords, 0, this.searchConfig)
        );
    }

    public execute(query: string, onComplete) {
        let abort = false;

        if (!this.matchedEntrySummaries || this.matchedEntrySummaries.length === 0) abort = true;

        onComplete = onComplete || this.searchConfig.onComplete;

        if (!onComplete) abort = true;

        if (abort) {
            if (onComplete) {
                onComplete([]);
                return;
            } else {
                return [];
            }
        }

        if (!query || query.length === 0) {
            onComplete(this.matchedEntrySummaries);
            return;
        }

        // allow pre-tokenised search terms to be supplied
        let keywords = [];
        if (Array.isArray(query)) keywords = query;
        else if (query.length > 0) keywords = tokenise(query);

        // Create a timer to make the search run async
        window.setTimeout(() => {
            const results = this.filterExistingResults(this.matchedEntrySummaries, keywords);
            onComplete(results);
        }, 1);
    }
}
