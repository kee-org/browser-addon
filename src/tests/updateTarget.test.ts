// C8: popup side of offering to update an existing entry with a changed password.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    deliverFindMatchesResult,
    fetchEntryDetails,
    FETCH_ENTRY_TIMEOUT_MS,
    saveStateForExistingEntry,
    updateOfferVisible,
    withoutUpdateTarget
} from "../popup/updateTarget";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { SaveState } from "../common/SaveState";
import type { UpdateTarget } from "../common/SubmittedData";

const userField = (value: string) => new Field({ name: "Username", value, type: "text" });
const passField = (value: string) => new Field({ name: "Password", value, type: "password" });

const TARGET: UpdateTarget = { uuid: "entry-1", dbFileName: "passwords.kdbx", label: "alice" };

function existingEntry(uuid = "entry-1", fileName = "passwords.kdbx") {
    return new Entry({
        uuid,
        title: "GitHub",
        URLs: ["https://github.com/"],
        fields: [userField("alice"), passField("old-pw")],
        database: { fileName }
    } as Partial<Entry>);
}

function saveStateWith(submittedData: any, extra: Partial<SaveState> = {}): SaveState {
    return {
        newEntry: new Entry({}),
        titleResetValue: "",
        showURLMismatchWarning: false,
        submittedData: {
            url: "https://github.com/session",
            title: "Sign in to GitHub",
            // Submitted fields carry the locators the page supplied, as reconcileFieldLists expects.
            fields: [
                new Field({ name: "Username", value: "alice", type: "text", locators: [new Locator({ type: "text", id: "user" })] }),
                new Field({ name: "Password", value: "new-pw", type: "password", locators: [new Locator({ type: "password", id: "pass" })] })
            ],
            isPasswordChangeForm: false,
            isRegistrationForm: false,
            ...submittedData
        },
        ...extra
    } as unknown as SaveState;
}

describe("updateOfferVisible", () => {
    it("shown when an offer is pending and the save view is not editing an entry", () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        expect(updateOfferVisible(ss, false)).toBe(true);
    });

    it("hidden once the save view is editing the existing entry", () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        expect(updateOfferVisible(ss, true)).toBe(false);
    });

    it("hidden when there is no offer", () => {
        expect(updateOfferVisible(saveStateWith({}), false)).toBe(false);
    });
});

describe("withoutUpdateTarget", () => {
    it("removes the offer and keeps the rest of the submitted data", () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        const result = withoutUpdateTarget(ss);
        expect(result.submittedData?.updateTarget).toBeUndefined();
        expect(result.submittedData?.url).toBe("https://github.com/session");
        expect(result.submittedData?.fields).toEqual(ss.submittedData?.fields);
    });

    it("does not mutate the input", () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        withoutUpdateTarget(ss);
        expect(ss.submittedData?.updateTarget).toEqual(TARGET);
    });

    it("returns the same state when there is no offer", () => {
        const ss = saveStateWith({});
        expect(withoutUpdateTarget(ss)).toBe(ss);
    });
});

describe("saveStateForExistingEntry", () => {
    it("writes the submitted password into the existing entry and keeps its title", async () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        const result = await saveStateForExistingEntry(ss, existingEntry());
        expect(result.newEntry.uuid).toBe("entry-1");
        expect(result.newEntry.title).toBe("GitHub");
        expect(result.newEntry.fields.find(f => f.type === "password")?.value).toBe("new-pw");
        expect(result.titleResetValue).toBe("GitHub");
        expect(result.showURLMismatchWarning).toBe(false);
        expect(result.lastActiveAt).toBeInstanceOf(Date);
    });

    it("does not mutate the entry or the save state it was given", async () => {
        const ss = saveStateWith({ updateTarget: TARGET });
        const entry = existingEntry();
        const newEntryBefore = ss.newEntry;
        await saveStateForExistingEntry(ss, entry);
        expect(entry.fields.find(f => f.type === "password")?.value).toBe("old-pw");
        expect(ss.newEntry).toBe(newEntryBefore);
    });
});

describe("fetchEntryDetails and deliverFindMatchesResult", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("asks the background for the entry by uuid and database file name", async () => {
        const send = vi.fn();
        void fetchEntryDetails(TARGET, send);
        expect(send).toHaveBeenCalledWith({
            findMatches: { uuid: "entry-1", DBfilename: "passwords.kdbx" }
        });
        // Let the pending fetch time out so no timer leaks.
        await vi.advanceTimersByTimeAsync(FETCH_ENTRY_TIMEOUT_MS);
    });

    it("resolves with the matching entry from the answer", async () => {
        const entry = existingEntry();
        const pending = fetchEntryDetails(TARGET, () => {});
        expect(deliverFindMatchesResult([entry])).toBe(true);
        expect(await pending).toBe(entry);
    });

    it("ignores an answer for a different entry and keeps waiting", async () => {
        const pending = fetchEntryDetails(TARGET, () => {});
        expect(deliverFindMatchesResult([existingEntry("other-entry")])).toBe(false);
        expect(deliverFindMatchesResult([existingEntry("entry-1", "other.kdbx")])).toBe(false);
        const entry = existingEntry();
        expect(deliverFindMatchesResult([entry])).toBe(true);
        expect(await pending).toBe(entry);
    });

    it("an empty answer means the entry no longer exists", async () => {
        const pending = fetchEntryDetails(TARGET, () => {});
        deliverFindMatchesResult([]);
        expect(await pending).toBeUndefined();
    });

    it("no answer in time resolves undefined", async () => {
        const pending = fetchEntryDetails(TARGET, () => {});
        await vi.advanceTimersByTimeAsync(FETCH_ENTRY_TIMEOUT_MS);
        expect(await pending).toBeUndefined();
    });

    it("after resolving, a later answer is not delivered to the old request", async () => {
        const pending = fetchEntryDetails(TARGET, () => {});
        deliverFindMatchesResult([existingEntry()]);
        await pending;
        expect(deliverFindMatchesResult([existingEntry()])).toBe(false);
    });

    it("a send that throws resolves undefined", async () => {
        const result = await fetchEntryDetails(TARGET, () => {
            throw new Error("port disconnected");
        });
        expect(result).toBeUndefined();
    });
});
