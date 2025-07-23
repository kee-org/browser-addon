// Routing of JSON-RPC responses in kprpcClient.processJSONRPCresponse. Each response must reach
// the callback registered for its id, and that callback must be unregistered once it has run.
// The kprpcClient module is imported with its singleton dependencies mocked out, because this
// method only needs the session manager it is given.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../background/KF", () => ({ kee: {} }));
vi.mock("../background/AccountManager", () => ({ accountManager: {} }));

const { kprpcClient } = await import("../background/kprpcClient");
const { KeeLog } = await import("../common/Logger");

function fakeSessionManager() {
    return { invokeCallback: vi.fn(), unregisterCallback: vi.fn() };
}

function processResponse(obj: any, sm: any) {
    // The method does not use `this` for these branches, so an empty receiver is enough
    (kprpcClient.prototype as any).processJSONRPCresponse.call({}, obj, sm);
}

describe("kprpcClient response routing", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it("delivers a truthy result to its callback and unregisters the callback", () => {
        const sm = fakeSessionManager();
        const response = { id: 1, result: { name: "entry" } };

        processResponse(response, sm);

        expect(sm.invokeCallback).toHaveBeenCalledTimes(1);
        expect(sm.invokeCallback).toHaveBeenCalledWith(1, response);
        expect(sm.unregisterCallback).toHaveBeenCalledWith(1);
    });

    it("delivers a null result to its callback and unregisters the callback", () => {
        const sm = fakeSessionManager();
        const response = { id: 2, result: null };

        processResponse(response, sm);

        expect(sm.invokeCallback).toHaveBeenCalledTimes(1);
        expect(sm.invokeCallback).toHaveBeenCalledWith(2, response);
        expect(sm.unregisterCallback).toHaveBeenCalledWith(2);
    });

    it("delivers a false result to its callback and unregisters the callback", () => {
        const sm = fakeSessionManager();
        const response = { id: 3, result: false };

        processResponse(response, sm);

        expect(sm.invokeCallback).toHaveBeenCalledTimes(1);
        expect(sm.invokeCallback).toHaveBeenCalledWith(3, response);
        expect(sm.unregisterCallback).toHaveBeenCalledWith(3);
    });

    it("delivers an error response to its callback and unregisters the callback", () => {
        const errorSpy = vi.spyOn(KeeLog, "error").mockImplementation(() => {});
        const sm = fakeSessionManager();
        const response = { id: 4, error: { code: -1, message: "boom" }, message: "error" };

        processResponse(response, sm);

        expect(errorSpy).toHaveBeenCalled();
        expect(sm.invokeCallback).toHaveBeenCalledTimes(1);
        expect(sm.invokeCallback).toHaveBeenCalledWith(4, response);
        expect(sm.unregisterCallback).toHaveBeenCalledWith(4);
    });

    it("keeps an error response that carries a false result on the error path", () => {
        const errorSpy = vi.spyOn(KeeLog, "error").mockImplementation(() => {});
        const sm = fakeSessionManager();
        const response = { id: 5, result: false, error: { code: -1, message: "boom" } };

        processResponse(response, sm);

        expect(errorSpy).toHaveBeenCalled();
        expect(sm.invokeCallback).toHaveBeenCalledWith(5, response);
        expect(sm.unregisterCallback).toHaveBeenCalledWith(5);
    });
});
