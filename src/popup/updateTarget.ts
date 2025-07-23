// Offer to update an existing entry when the submitted password differs from the saved one.
// Kept in plain functions so the popup's Vue components only wire them up.
import type { SaveState } from "../common/SaveState";
import type { UpdateTarget } from "../common/SubmittedData";
import type { AddonMessage } from "../common/AddonMessage";
import { Entry } from "../common/model/Entry";
import { reconcileURLs } from "./reconcileURLs";
import { supplementExistingEntry } from "./supplementEntryState";

// How long the popup waits for KeePassRPC to return the entry before giving up.
export const FETCH_ENTRY_TIMEOUT_MS = 10000;

// Whether the update offer should be shown: an offer is pending and the save view is not already
// editing an existing entry (after the user chooses "update", the normal edit view takes over).
export function updateOfferVisible(ss: SaveState, editingExisting: boolean): boolean {
    return !!ss?.submittedData?.updateTarget && !editingExisting;
}

// Returns the save state without the update offer. Used when the user chooses to save as a new
// entry instead, so the offer does not reappear.
export function withoutUpdateTarget(ss: SaveState): SaveState {
    if (!ss.submittedData?.updateTarget) return ss;
    const { updateTarget, ...submittedData } = ss.submittedData;
    return { ...ss, submittedData };
}

// The same state the entry's edit (pencil) action builds: the existing entry's details, with the
// submitted username and password written into it. Inputs are not mutated.
export async function saveStateForExistingEntry(ss: SaveState, entry: Entry): Promise<SaveState> {
    const { urls, showWarning } = await reconcileURLs(entry.URLs, ss.submittedData?.url);
    return {
        ...ss,
        newEntry: supplementExistingEntry(entry, ss, urls),
        titleResetValue: entry.title,
        lastActiveAt: new Date(),
        showURLMismatchWarning: showWarning
    };
}

// The background answers a findMatches request with findMatchesResult. The popup routes those
// answers here; only one fetch is waited for at a time.
let waiting: { target: UpdateTarget; done: (entry: Entry | undefined) => void } | undefined;

// Asks the background for the full details of the target entry. Resolves with undefined when the
// entry cannot be found or the background does not answer in time. The send function is passed in
// so this stays testable without the port.
export function fetchEntryDetails(
    target: UpdateTarget,
    send: (msg: AddonMessage) => void,
    timeoutMs: number = FETCH_ENTRY_TIMEOUT_MS
): Promise<Entry | undefined> {
    return new Promise<Entry | undefined>(resolve => {
        const request = {
            target,
            done: (entry: Entry | undefined) => {
                clearTimeout(timer);
                if (waiting === request) waiting = undefined;
                resolve(entry);
            }
        };
        // Only called after this point, so the timer exists by the time done() clears it.
        const timer = setTimeout(() => request.done(undefined), timeoutMs);
        waiting = request;
        try {
            send({
                findMatches: { uuid: target.uuid, DBfilename: target.dbFileName }
            } as AddonMessage);
        } catch (e) {
            request.done(undefined);
        }
    });
}

// Called with every findMatchesResult the popup receives. Returns true when it answered the
// pending fetch. An answer for a different entry (from an expanded search result) is ignored.
// An empty answer for the target means the entry no longer exists.
export function deliverFindMatchesResult(results: Entry[] | undefined): boolean {
    if (!waiting) return false;
    const { target, done } = waiting;
    const match = (results ?? []).find(
        e => e.uuid === target.uuid && (e.database?.fileName ?? "") === target.dbFileName
    );
    if (match) {
        done(match);
        return true;
    }
    if (!results?.length) {
        done(undefined);
    }
    return false;
}
