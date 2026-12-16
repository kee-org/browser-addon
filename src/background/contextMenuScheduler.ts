// Coalesces bursts of "rebuild the context menu" requests into as few rebuilds as possible, without
// ever losing a request. It has no dependency on Kee or the browser so it can be unit tested.
//
// - request(): rebuilds after a short debounce. A request made while a rebuild is running marks the
//   work dirty and exactly one more rebuild runs straight after the current one finishes.
// - runNow(): rebuilds without waiting for the debounce. Resolves when the rebuild (and any
//   follow-up rebuild) is complete.

export interface CoalescingRunnerOptions {
    delayMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    onError?: (e: unknown) => void;
}

export function createCoalescingRunner(work: () => Promise<void>, options: CoalescingRunnerOptions = {}) {
    const delayMs = options.delayMs ?? 75;
    const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as any));
    let timer: unknown = null;
    let running: Promise<void> | null = null;
    let dirty = false;

    async function loop() {
        do {
            dirty = false;
            try {
                await work();
            } catch (e) {
                options.onError?.(e);
            }
        } while (dirty);
        // Cleared synchronously with the final dirty check so a request can never fall in between.
        running = null;
    }

    function start() {
        if (!running) running = loop();
        return running;
    }

    return {
        request() {
            if (running) {
                dirty = true;
                return;
            }
            if (timer !== null) return;
            timer = setTimer(() => {
                timer = null;
                start();
            }, delayMs);
        },
        runNow(): Promise<void> {
            if (timer !== null) {
                clearTimer(timer);
                timer = null;
            }
            if (running) {
                dirty = true;
                return running;
            }
            return start();
        }
    };
}
