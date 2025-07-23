import { beforeEach, describe, expect, it } from "vitest";
import NonReactiveStore from "../../store/NonReactiveStore";
import { createDefaultState, defaults, type KeeState } from "../../store/KeeState";
import { KeeNotification } from "../../common/KeeNotification";
import { SaveState } from "../../common/SaveState";
import { Database } from "../../common/model/Database";

// Snapshot of the shared template taken before any test runs. If a store ever writes into
// `defaults` again, every test below fails because the template no longer matches this.
const templateSnapshot = structuredClone(defaults);

const noopDistributor = () => {};
const newStore = () => new NonReactiveStore(noopDistributor);

const sampleNotification = () => new KeeNotification("test", [], "notification-1", ["message"], "Low");

describe("NonReactiveStore initial state", () => {
    beforeEach(() => {
        expect(defaults).toEqual(templateSnapshot);
    });

    it("createDefaultState returns a new object on every call", () => {
        const a = createDefaultState();
        const b = createDefaultState();
        expect(a).not.toBe(b);
        expect(a.notifications).not.toBe(b.notifications);
        expect(a.KeePassDatabases).not.toBe(b.KeePassDatabases);
        expect(a.saveState).not.toBe(b.saveState);
        expect(a.saveEntryResult).not.toBe(b.saveEntryResult);
    });

    it("a store's state is not the exported defaults object", () => {
        const store = newStore();
        expect(store.state).not.toBe(defaults);
        expect(store.state.saveState).not.toBe(defaults.saveState);
        expect(store.state.notifications).not.toBe(defaults.notifications);
    });
});

describe("NonReactiveStore mutations do not leak into defaults", () => {
    beforeEach(() => {
        expect(defaults).toEqual(templateSnapshot);
    });

    it("primitive mutators leave defaults unchanged", () => {
        const store = newStore();
        store.updateConnected(true, false);
        store.updateGeneratedPassword("s3cret-generated", false);
        store.updateCurrentSearchTerm("bank", false);
        store.updateLatestConnectionError("boom", false);
        expect(store.state.connected).toBe(true);
        expect(store.state.generatedPassword).toBe("s3cret-generated");
        expect(defaults).toEqual(templateSnapshot);
    });

    it("collection mutators leave defaults unchanged", () => {
        const store = newStore();
        store.updateKeePassDatabases([new Database({ fileName: "live.kdbx" })], false);
        store.addNotification(sampleNotification(), false);
        expect(store.state.KeePassDatabases.length).toBe(1);
        expect(store.state.notifications.length).toBe(1);
        expect(defaults).toEqual(templateSnapshot);
        expect(defaults.KeePassDatabases).toEqual([]);
        expect(defaults.notifications).toEqual([]);
    });

    it("mutating the nested saveState in place leaves defaults unchanged", () => {
        const store = newStore();
        store.updateSubmittedData({ username: "alice", password: "hunter2" } as never, false);
        expect(store.state.saveState.submittedData).toBeDefined();
        expect(defaults.saveState.submittedData).toBeUndefined();
        expect(defaults).toEqual(templateSnapshot);
    });

    it("replacing saveState leaves defaults unchanged", () => {
        const store = newStore();
        const replacement = new SaveState();
        replacement.showURLMismatchWarning = true;
        store.updateSaveState(replacement, false);
        expect(defaults.saveState.showURLMismatchWarning).toBeUndefined();
        expect(defaults).toEqual(templateSnapshot);
    });
});

describe("NonReactiveStore instances are independent", () => {
    beforeEach(() => {
        expect(defaults).toEqual(templateSnapshot);
    });

    it("a mutation on one store is not visible in another", () => {
        const first = newStore();
        const second = newStore();
        first.updateConnected(true, false);
        first.addNotification(sampleNotification(), false);
        expect(second.state.connected).toBe(false);
        expect(second.state.notifications).toEqual([]);
        expect(second.state).not.toBe(first.state);
        expect(defaults).toEqual(templateSnapshot);
    });
});

describe("resetting a NonReactiveStore", () => {
    beforeEach(() => {
        expect(defaults).toEqual(templateSnapshot);
    });

    it("resetTo with a fresh default state yields a copy that does not alias defaults", () => {
        const store = newStore();
        store.updateConnected(true, false);
        store.addNotification(sampleNotification(), false);

        const fresh: KeeState = createDefaultState();
        store.resetTo(fresh);
        expect(store.state).toBe(fresh);
        expect(store.state.connected).toBe(false);
        expect(store.state.notifications).toEqual([]);

        store.updateConnected(true, false);
        store.addNotification(sampleNotification(), false);
        expect(defaults).toEqual(templateSnapshot);
        expect(defaults.notifications).toEqual([]);
    });

    it("a store created after another has been mutated still starts clean", () => {
        const dirty = newStore();
        dirty.updateConnected(true, false);
        dirty.addNotification(sampleNotification(), false);

        const clean = newStore();
        expect(clean.state.connected).toBe(false);
        expect(clean.state.notifications).toEqual([]);
    });
});
