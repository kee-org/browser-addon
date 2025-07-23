export interface WaitOptions {
    // Total time to wait before failing. Defaults to 15 seconds.
    timeout?: number;
    // Delay between checks. Defaults to 100 ms.
    interval?: number;
    // Used in the failure message.
    description?: string;
}

// Polls `check` until it returns a truthy value, then resolves with that value. This is the only
// way the tests wait for the extension: a check either passes or times out. Exceptions thrown by
// `check` count as "not yet" and are reported if the wait times out.
export async function waitFor<T>(
    check: () => T | Promise<T>,
    options: WaitOptions = {}
): Promise<NonNullable<T>> {
    const timeout = options.timeout ?? 15000;
    const interval = options.interval ?? 100;
    const started = Date.now();
    let lastError: unknown;
    for (;;) {
        try {
            const value = await check();
            if (value) return value as NonNullable<T>;
            lastError = undefined;
        } catch (e) {
            lastError = e;
        }
        if (Date.now() - started >= timeout) {
            const why = lastError ? ` (last error: ${(lastError as Error).message ?? lastError})` : "";
            throw new Error(
                `Timed out after ${timeout} ms waiting for ${options.description ?? "condition"}${why}`
            );
        }
        await new Promise(resolve => setTimeout(resolve, interval));
    }
}

// Only for asserting that something did NOT happen (for example, no autofill for a
// NeverAutoFill entry). A positive result is always awaited with waitFor. Once the mock has
// answered a query, the extension's reply reaches the page within milliseconds, so the window
// only needs to be generous, not exact.
export function quietWindow(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
