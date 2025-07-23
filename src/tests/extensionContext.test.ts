import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extensionContextAlive } from "../page/extensionContext";

describe("extensionContextAlive", () => {
    let originalIdDescriptor: PropertyDescriptor | undefined;

    beforeEach(() => {
        originalIdDescriptor = Object.getOwnPropertyDescriptor(chrome.runtime, "id");
    });

    afterEach(() => {
        if (originalIdDescriptor) {
            Object.defineProperty(chrome.runtime, "id", originalIdDescriptor);
        } else {
            delete (chrome.runtime as { id?: string }).id;
        }
    });

    it("reports the extension context as alive while the runtime has an id", () => {
        Object.defineProperty(chrome.runtime, "id", { value: "kee-test-id", configurable: true });

        expect(extensionContextAlive()).toBe(true);
    });

    it("reports the extension context as dead when the runtime has no id", () => {
        Object.defineProperty(chrome.runtime, "id", { value: undefined, configurable: true });

        expect(extensionContextAlive()).toBe(false);
    });

    it("reports the extension context as dead when reading the runtime id throws", () => {
        Object.defineProperty(chrome.runtime, "id", {
            get() {
                throw new Error("Extension context invalidated.");
            },
            configurable: true
        });

        expect(extensionContextAlive()).toBe(false);
    });
});
