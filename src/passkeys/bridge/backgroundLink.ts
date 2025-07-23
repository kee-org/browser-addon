// The bridge's port to the background (port name "passkeyBridge", PASSKEYS_PLAN 9.4). Reconnects with backoff
// (250 ms, 1 s, 3 s, then every 10 s while the page is visible or a call is active). It never sends anything
// before the background's `ready`, which the caller tracks. Pure except for the injected chrome-like api.
export const PORT_NAME = "passkeyBridge";
const BACKOFF_MS = [250, 1000, 3000];
const STEADY_MS = 10000;

export interface RuntimePort {
    postMessage(message: unknown): void;
    onMessage: { addListener(fn: (message: unknown) => void): void };
    onDisconnect: { addListener(fn: () => void): void };
}

export interface RuntimeApi {
    connect(info: { name: string }): RuntimePort;
}

export interface LinkHandlers {
    onMessage(message: unknown): void;
    onDisconnect(): void;
    // Whether the page is visible, for the steady retry rule.
    visible(): boolean;
}

export interface BackgroundLink {
    // Opens the port if it is not open. Safe to call often.
    ensure(): void;
    send(message: unknown): boolean;
    connected(): boolean;
}

export function createBackgroundLink(
    api: RuntimeApi,
    handlers: LinkHandlers,
    timers: { setTimer(fn: () => void, ms: number): unknown }
): BackgroundLink {
    let port: RuntimePort | null = null;
    let attempts = 0;
    let retryScheduled = false;

    function scheduleRetry(): void {
        if (retryScheduled) return;
        const delay = attempts < BACKOFF_MS.length ? BACKOFF_MS[attempts] : STEADY_MS;
        if (attempts >= BACKOFF_MS.length && !handlers.visible()) return;
        retryScheduled = true;
        attempts++;
        timers.setTimer(() => {
            retryScheduled = false;
            connect();
        }, delay);
    }

    function connect(): void {
        if (port !== null) return;
        try {
            const opened = api.connect({ name: PORT_NAME });
            opened.onMessage.addListener(message => handlers.onMessage(message));
            opened.onDisconnect.addListener(() => {
                port = null;
                handlers.onDisconnect();
                scheduleRetry();
            });
            port = opened;
            attempts = 0;
        } catch {
            // The extension context is gone (an orphaned script) or the browser refused: retry later.
            port = null;
            scheduleRetry();
        }
    }

    return {
        ensure() {
            if (port === null && !retryScheduled) connect();
        },
        send(message) {
            if (port === null) return false;
            try {
                port.postMessage(message);
                return true;
            } catch {
                return false;
            }
        },
        connected() {
            return port !== null;
        }
    };
}
