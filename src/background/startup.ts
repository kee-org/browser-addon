// Whether the background has finished starting up, which includes enabling the toolbar action. The
// action is disabled at every start (see main.ts), and the popup cannot be opened while it is, so
// anything that wants to open the popup right after the background was woken has to wait for this.
// No imports, so that any background module can use it without a cycle.

let complete = false;
let resolveStartup: () => void;

export const startupComplete: Promise<void> = new Promise<void>(resolve => {
    resolveStartup = resolve;
});

export function markStartupComplete(): void {
    complete = true;
    resolveStartup();
}

export function isStartupComplete(): boolean {
    return complete;
}
