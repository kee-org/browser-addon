// Watches individual auth requests for the browser finishing or abandoning them. The listeners exist
// only while at least one request is watched: a permanent <all_urls> listener would wake the
// service worker for every request in the browser.
import { KeeLog } from "../common/Logger";

export interface EventLike<T extends (...args: any[]) => void> {
    addListener(cb: T, filter?: { urls: string[] }): void;
    removeListener(cb: T): void;
}

export interface WebRequestEvents {
    onCompleted: EventLike<(d: { requestId: string | number; statusCode?: number }) => void>;
    onErrorOccurred: EventLike<(d: { requestId: string | number; error?: string }) => void>;
}

export interface RequestWatchHandlers {
    completed?(statusCode: number): void;
    error?(): void;
}

export class RequestWatch {
    private readonly handlers = new Map<string, RequestWatchHandlers>();
    private listening = false;
    private readonly events: WebRequestEvents;

    constructor(events: WebRequestEvents) {
        this.events = events;
    }

    // Replaces any handlers already watched for this request.
    watch(requestId: string | number, handlers: RequestWatchHandlers): void {
        this.handlers.set(String(requestId), handlers);
        if (!this.listening) {
            this.events.onCompleted.addListener(this.onCompleted, { urls: ["<all_urls>"] });
            this.events.onErrorOccurred.addListener(this.onErrorOccurred, { urls: ["<all_urls>"] });
            this.listening = true;
        }
    }

    unwatch(requestId: string | number): void {
        this.handlers.delete(String(requestId));
        if (this.handlers.size === 0 && this.listening) {
            this.events.onCompleted.removeListener(this.onCompleted);
            this.events.onErrorOccurred.removeListener(this.onErrorOccurred);
            this.listening = false;
        }
    }

    watchedCount(): number {
        return this.handlers.size;
    }

    private readonly onCompleted = (details: { requestId: string | number; statusCode?: number }) => {
        this.dispatch(details.requestId, handlers => handlers.completed?.(details.statusCode ?? 0));
    };

    private readonly onErrorOccurred = (details: { requestId: string | number }) => {
        this.dispatch(details.requestId, handlers => handlers.error?.());
    };

    // Runs the handler once, then stops watching the request. Exceptions stay inside this module.
    private dispatch(requestId: string | number, run: (handlers: RequestWatchHandlers) => void): void {
        const key = String(requestId);
        const handlers = this.handlers.get(key);
        if (!handlers) return;
        try {
            run(handlers);
        } catch (e) {
            KeeLog.warn("Network auth request watch handler failed for request ID " + key, e);
        } finally {
            if (this.handlers.get(key) === handlers) this.unwatch(key);
        }
    }
}
