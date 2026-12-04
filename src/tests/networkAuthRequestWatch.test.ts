import { describe, expect, it, vi } from "vitest";
import { RequestWatch, type WebRequestEvents } from "../background/networkAuthRequestWatch";

function fakeEvents() {
    const completed = new Set<(d: any) => void>();
    const errored = new Set<(d: any) => void>();
    const events: WebRequestEvents = {
        onCompleted: {
            addListener: vi.fn((cb: (d: any) => void) => completed.add(cb)),
            removeListener: vi.fn((cb: (d: any) => void) => completed.delete(cb))
        },
        onErrorOccurred: {
            addListener: vi.fn((cb: (d: any) => void) => errored.add(cb)),
            removeListener: vi.fn((cb: (d: any) => void) => errored.delete(cb))
        }
    };
    return {
        events,
        completed,
        errored,
        fireCompleted: (d: any) => [...completed].forEach(cb => cb(d)),
        fireErrored: (d: any) => [...errored].forEach(cb => cb(d))
    };
}

describe("RequestWatch", () => {
    it("adds no listeners until something is watched, and removes them after the last one", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        expect(fake.events.onCompleted.addListener).not.toHaveBeenCalled();

        watch.watch("a", {});
        watch.watch("b", {});
        expect(fake.events.onCompleted.addListener).toHaveBeenCalledTimes(1);
        expect(fake.events.onErrorOccurred.addListener).toHaveBeenCalledTimes(1);
        expect(fake.events.onCompleted.addListener).toHaveBeenCalledWith(expect.any(Function), { urls: ["<all_urls>"] });
        expect(watch.watchedCount()).toBe(2);

        watch.unwatch("a");
        expect(fake.events.onCompleted.removeListener).not.toHaveBeenCalled();
        watch.unwatch("b");
        expect(fake.events.onCompleted.removeListener).toHaveBeenCalledTimes(1);
        expect(fake.events.onErrorOccurred.removeListener).toHaveBeenCalledTimes(1);
        expect(fake.completed.size).toBe(0);
        expect(fake.errored.size).toBe(0);
        expect(watch.watchedCount()).toBe(0);
    });

    it("calls the completed handler with the status code, then stops watching that request", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        const completed = vi.fn();
        watch.watch(42, { completed });

        fake.fireCompleted({ requestId: "42", statusCode: 200 });
        fake.fireCompleted({ requestId: 42, statusCode: 200 });
        expect(completed).toHaveBeenCalledTimes(1);
        expect(completed).toHaveBeenCalledWith(200);
        expect(watch.watchedCount()).toBe(0);
    });

    it("calls the error handler once for an errored request", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        const error = vi.fn();
        watch.watch("e1", { error });

        fake.fireErrored({ requestId: "e1", error: "net::ERR_ABORTED" });
        fake.fireErrored({ requestId: "e1", error: "net::ERR_ABORTED" });
        expect(error).toHaveBeenCalledTimes(1);
    });

    it("ignores events for requests that are not watched", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        const completed = vi.fn();
        const error = vi.fn();
        watch.watch("mine", { completed, error });

        fake.fireCompleted({ requestId: "other", statusCode: 200 });
        fake.fireErrored({ requestId: "other" });
        expect(completed).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
        expect(watch.watchedCount()).toBe(1);
    });

    it("replaces the handlers of an earlier watch for the same request", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        const first = vi.fn();
        const second = vi.fn();
        watch.watch("r", { completed: first });
        watch.watch("r", { completed: second });

        fake.fireCompleted({ requestId: "r", statusCode: 401 });
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledWith(401);
    });

    it("catches a throwing handler so nothing is thrown into the browser, and still unwatches", () => {
        const fake = fakeEvents();
        const watch = new RequestWatch(fake.events);
        watch.watch("boom", {
            completed: () => {
                throw new Error("handler failed");
            }
        });

        expect(() => fake.fireCompleted({ requestId: "boom", statusCode: 200 })).not.toThrow();
        expect(watch.watchedCount()).toBe(0);
        expect(fake.completed.size).toBe(0);
    });
});
