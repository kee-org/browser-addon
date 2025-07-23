import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeeLog } from "../../common/Logger";
import { Port } from "../../common/port";

let posted: unknown[];

function connectWith(postMessage: (m: unknown) => void) {
    (chrome.runtime.connect as any).mockReturnValue({
        postMessage: vi.fn(postMessage),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
        onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
        disconnect: vi.fn()
    });
}

beforeEach(() => {
    posted = [];
    connectWith((m: unknown) => posted.push(m));
    Port.startup("browserPopup");
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("Port.postMessage", () => {
    it("posts the message when called as a method on Port", () => {
        const msg = { removeNotification: "abc" };
        Port.postMessage(msg as any);
        expect(posted).toEqual([msg]);
    });

    it("still posts the message when the method is detached from Port", () => {
        const msg = { removeNotification: "xyz" };
        const pm = Port.postMessage;
        pm(msg as any);
        expect(posted).toEqual([msg]);
    });

    it("does not throw when the underlying port fails, and logs the real error", () => {
        connectWith(() => {
            throw new Error("port is closed");
        });
        Port.startup("browserPopup");
        const warn = vi.spyOn(KeeLog, "warn").mockImplementation(() => undefined);

        expect(() => Port.postMessage({ removeNotification: "id" } as any)).not.toThrow();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain("port is closed");
    });
});
