// Remembers that the popup was just opened in order to show the password generator (context menu
// item or keyboard command), and what the generator should know about the field it was opened for.
// The popup asks for this record once, as it starts. One slot, one-shot, short lived: a popup that
// the user opens by hand later must not start in generator mode.
// No kee import here, so the logic can be tested on its own.
import type { GeneratorTarget } from "../common/AddonMessage";
import { passwordRulesAttribute } from "../common/passwordRules";

export const GENERATOR_LAUNCH_TTL_MS = 10000;
// How long to wait for the page frame to say whether it holds a field that can take the password.
export const GENERATOR_TARGET_REPLY_TIMEOUT_MS = 1500;

// How long the popup waits for Kee to be connected to a password manager before it gives up on
// showing the generator. Short, because the popup shows nothing until it has decided.
export const GENERATOR_CONNECT_WAIT_MS = 2000;

// Resolves true as soon as the condition holds, false if it does not within timeoutMs.
export async function waitUntil(
    condition: () => boolean,
    timeoutMs: number,
    intervalMs = 100
): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    return true;
}

export const NO_GENERATOR_TARGET: GeneratorTarget = { canInsert: false };

export interface GeneratorLaunch {
    tabId: number;
    // The frame that was asked about the field. Undefined when there is no field to fill.
    frameId?: number;
    target: GeneratorTarget;
}

interface PendingLaunch {
    tabId: number;
    frameId?: number;
    expiresAt: number;
    // Set once the popup has asked, so that a second popup does not get the same launch.
    consumed: boolean;
    answer: Promise<GeneratorTarget>;
    resolveAnswer: (target: GeneratorTarget) => void;
}

// Only what the generator needs, and only of the expected types: the answer is built from page DOM.
function sanitise(target: GeneratorTarget | undefined): GeneratorTarget {
    if (!target || target.canInsert !== true) return NO_GENERATOR_TARGET;
    const passwordRules = passwordRulesAttribute(target.passwordRules);
    return passwordRules === undefined ? { canInsert: true } : { canInsert: true, passwordRules };
}

export class GeneratorLaunchRegistry {
    private pending: PendingLaunch | null = null;

    // now is injectable so that expiry can be tested without waiting.
    constructor(
        private now: () => number = () => Date.now(),
        private ttlMs: number = GENERATOR_LAUNCH_TTL_MS,
        private replyTimeoutMs: number = GENERATOR_TARGET_REPLY_TIMEOUT_MS
    ) {}

    // Replaces any earlier launch. With a frame, the caller must now ask that frame about its field
    // and pass the page's answer to answerReceived; without one, the generator can only copy.
    begin(tabId: number, frameId?: number): void {
        this.pending?.resolveAnswer(NO_GENERATOR_TARGET);
        let resolveAnswer: (target: GeneratorTarget) => void;
        const answer = new Promise<GeneratorTarget>(resolve => {
            resolveAnswer = resolve;
        });
        const launch: PendingLaunch = {
            tabId,
            frameId,
            expiresAt: this.now() + this.ttlMs,
            consumed: false,
            answer,
            resolveAnswer
        };
        if (frameId === undefined) {
            resolveAnswer(NO_GENERATOR_TARGET);
        } else {
            // A page that never answers must not leave the popup waiting.
            const timer = setTimeout(() => resolveAnswer(NO_GENERATOR_TARGET), this.replyTimeoutMs);
            answer.then(() => clearTimeout(timer));
        }
        this.pending = launch;
    }

    // The page frame's answer. Ignored unless it comes from the frame that was asked.
    answerReceived(tabId: number, frameId: number, target: GeneratorTarget | undefined): void {
        const launch = this.pending;
        if (!launch || launch.tabId !== tabId || launch.frameId !== frameId) return;
        launch.resolveAnswer(sanitise(target));
    }

    // Returns and clears the launch. Null when there is none or it has expired. Waits for the
    // page's answer (at most replyTimeoutMs), which is still accepted while waiting.
    async consume(): Promise<GeneratorLaunch | null> {
        const launch = this.pending;
        if (!launch || launch.consumed) return null;
        launch.consumed = true;
        if (this.now() >= launch.expiresAt) {
            launch.resolveAnswer(NO_GENERATOR_TARGET);
            if (this.pending === launch) this.pending = null;
            return null;
        }
        const target = await launch.answer;
        if (this.pending === launch) this.pending = null;
        return { tabId: launch.tabId, frameId: launch.frameId, target };
    }

    clear(): void {
        this.pending?.resolveAnswer(NO_GENERATOR_TARGET);
        this.pending = null;
    }
}

export const generatorLaunches = new GeneratorLaunchRegistry();
