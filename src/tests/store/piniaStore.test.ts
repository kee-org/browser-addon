import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import useStore from "../../store/index";
import { createDefaultState, defaults } from "../../store/KeeState";
import { KeeNotification } from "../../common/KeeNotification";

// Pinia options stores call their state() factory, so the factory must not hand out the
// shared `defaults` object. These tests run under the node environment with a real Pinia.

const templateSnapshot = structuredClone(defaults);
const sampleNotification = () => new KeeNotification("test", [], "notification-1", ["message"], "Low");

describe("Pinia kee store state", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        expect(defaults).toEqual(templateSnapshot);
    });

    it("mutations through actions leave defaults unchanged", () => {
        const store = useStore();
        store.updateConnected(true, false);
        store.updateGeneratedPassword("pinia-secret", false);
        store.addNotification(sampleNotification(), false);
        store.updateSubmittedData({ username: "alice" } as never, false);
        expect(store.connected).toBe(true);
        expect(defaults).toEqual(templateSnapshot);
        expect(defaults.notifications).toEqual([]);
        expect(defaults.saveState.submittedData).toBeUndefined();
    });

    it("two pinia instances do not share state", () => {
        setActivePinia(createPinia());
        const first = useStore();
        setActivePinia(createPinia());
        const second = useStore();
        expect(first).not.toBe(second);

        first.updateConnected(true, false);
        first.addNotification(sampleNotification(), false);
        expect(second.connected).toBe(false);
        expect(second.notifications).toEqual([]);
        expect(defaults).toEqual(templateSnapshot);
    });

    it("$reset yields a fresh copy that does not alias defaults", () => {
        const store = useStore();
        store.updateConnected(true, false);
        store.addNotification(sampleNotification(), false);

        store.$reset();
        expect(store.connected).toBe(false);
        expect(store.notifications).toEqual([]);

        store.updateConnected(true, false);
        store.addNotification(sampleNotification(), false);
        expect(defaults).toEqual(templateSnapshot);
    });

    it("the state factory returns independent objects", () => {
        const a = createDefaultState();
        const b = createDefaultState();
        expect(a.saveState).not.toBe(b.saveState);
        expect(a.notifications).not.toBe(b.notifications);
    });
});
