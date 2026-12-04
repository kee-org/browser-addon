// Chooses the entry for an automated fill from what this sign-in has already established: the
// entry Kee filled or the user picked, and the username the user typed or the page holds. No DOM
// and no config here, so the rules can be tested on their own.

import { Entry } from "../common/model/Entry";
import type { FlowHint } from "../common/signInFlowTypes";
import { pickEntryByUsername, usernameMatchStrength } from "../common/usernameMatch";

export type FlowChoice =
    | { kind: "none" } // the flow has no say; use the normal choice
    | {
          kind: "entry";
          entry: Entry;
          reason: "flow" | "username";
          weak: boolean;
          ambiguous: boolean;
      }
    | { kind: "noMatch" }; // a known username matches no entry: fill nothing

function hasText(value: string | null | undefined): boolean {
    return !!value && value.trim().length > 0;
}

// A username the page holds for this sign-in. A positive-only value can choose an entry but never
// blocks the normal choice when it matches nothing (for example a hidden token that looks like a name).
export type PageHeldUsername = { value: string; positiveOnly: boolean };

function entryChoice(
    entry: Entry,
    reason: "flow" | "username",
    weak: boolean,
    ambiguous: boolean
): FlowChoice {
    return { kind: "entry", entry, reason, weak, ambiguous };
}

// The choice for a username that identifies entries, or undefined when it matches nothing
function choiceFromPick(
    picked: ReturnType<typeof pickEntryByUsername<Entry>>
): FlowChoice | undefined {
    if (picked.kind === "strong") {
        return entryChoice(picked.entries[0], "username", false, picked.entries.length > 1);
    }
    if (picked.kind === "weak") return entryChoice(picked.entry, "username", true, false);
    return undefined;
}

// entries are in display order (highest relevance first). Returns the first one that the flow picks.
export function chooseEntryForFlow(
    entries: Entry[],
    hint: FlowHint | undefined,
    pageHeld: PageHeldUsername | undefined
): FlowChoice {
    const usernameOf = (e: Entry) => Entry.getUsernameField(e)?.value;
    const heldUsername = hasText(pageHeld?.value) ? pageHeld.value : undefined;
    const positiveOnly = pageHeld?.positiveOnly === true;

    if (hint?.entry) {
        const remembered = entries.find(
            e => e.uuid === hint.entry.uuid && e.database?.fileName === hint.entry.dbFileName
        );
        if (remembered && positiveOnly) {
            // A positive-only value overrides the remembered entry only when it identifies another one
            const picked = heldUsername
                ? pickEntryByUsername(heldUsername, entries, usernameOf)
                : undefined;
            const matches =
                picked?.kind === "strong"
                    ? picked.entries
                    : picked?.kind === "weak"
                      ? [picked.entry]
                      : [];
            if (matches.length > 0 && !matches.includes(remembered)) {
                return choiceFromPick(picked);
            }
            return entryChoice(remembered, "flow", false, false);
        }
        // The page's own username wins over the remembered entry when it names someone else
        const entryUsername = remembered ? usernameOf(remembered) : undefined;
        const pageContradictsEntry =
            !!heldUsername &&
            hasText(entryUsername) &&
            usernameMatchStrength(heldUsername, entryUsername) === "none";
        if (remembered && !pageContradictsEntry) {
            return entryChoice(remembered, "flow", false, false);
        }
    }

    // Password-only entries cannot be told apart by username, so the normal choice stands
    if (!entries.some(e => hasText(usernameOf(e)))) return { kind: "none" };

    if (heldUsername) {
        const choice = choiceFromPick(pickEntryByUsername(heldUsername, entries, usernameOf));
        // A positive-only value that matches nothing falls through to the hinted username
        if (choice || !positiveOnly) return choice ?? { kind: "noMatch" };
    }

    const hintedUsername = hasText(hint?.username) ? hint.username : undefined;
    if (!hintedUsername) return { kind: "none" };
    const picked = pickEntryByUsername(hintedUsername, entries, usernameOf);
    return choiceFromPick(picked) ?? { kind: "noMatch" };
}
