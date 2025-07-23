// Routes a generated password from the generator panel to the page frame that holds the recorded
// field, and turns the page's answer into the result the panel shows. No kee import here: the
// frame lookup is passed in, so the routing can be tested on its own.
import { Action } from "../common/Action";
import type { InsertResult } from "../common/insertResult";
import type { ContextTarget, ContextTargetRegistry } from "./contextTarget";

export const FILL_REPLY_TIMEOUT_MS = 3000;

// True when a port's sender is one of Kee's own extension pages (the generator panel), rather than
// a content script or a web page. extensionBase is chrome.runtime.getURL("").
export function isKeeExtensionSender(senderUrl: string | undefined, extensionBase: string): boolean {
    return typeof senderUrl === "string" && senderUrl.startsWith(extensionBase);
}

export interface FramePort {
    postMessage(message: unknown): void;
}

export class ContextInserter {
    // Resolves the pending insert when the page answers. One insert is in flight at a time.
    private pendingReply: ((result: InsertResult) => void) | null = null;

    constructor(
        private registry: ContextTargetRegistry,
        private framePortOf: (tabId: number, frameId: number) => FramePort | undefined,
        private timeoutMs: number = FILL_REPLY_TIMEOUT_MS
    ) {}

    // The value is sent to the page and never stored or logged here.
    async insert(tabId: number, value: string): Promise<InsertResult> {
        if (typeof value !== "string" || value.length === 0) return "failed";
        const target: ContextTarget | null = this.registry.consume(tabId);
        if (!target) return "no-target";
        const port = this.framePortOf(tabId, target.frameId);
        if (!port) return "no-target";

        return new Promise<InsertResult>(resolve => {
            let timer: ReturnType<typeof setTimeout> = null;
            const finish = (result: InsertResult) => {
                clearTimeout(timer);
                if (this.pendingReply === finish) this.pendingReply = null;
                resolve(result);
            };
            timer = setTimeout(() => finish("failed"), this.timeoutMs);
            this.pendingReply = finish;
            try {
                port.postMessage({ action: Action.FillContextTarget, value });
            } catch {
                finish("failed");
            }
        });
    }

    // Called with the page's answer (Action.FillContextTargetResult).
    replyReceived(result: InsertResult): void {
        this.pendingReply?.(result);
    }
}
