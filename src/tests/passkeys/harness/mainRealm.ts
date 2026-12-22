// A jsdom-free stand-in for the MAIN-world realm (window, CredentialsContainer, WebAuthn classes). The
// built-ins come from Node 22, which has the same ArrayBuffer, typed array, Promise and AbortSignal
// behaviour the wrapper depends on. Everything WebAuthn- or DOM-specific is a fake that the test controls.
import { captureIntrinsics, type Intrinsics } from "../../../passkeys/main/intrinsics";

export interface FakeWindow {
    postMessage: (message: unknown, targetOrigin: string, transfer?: unknown[]) => void;
    addEventListener: (...args: unknown[]) => void;
    top?: unknown;
}

export function builtinRealm(overrides: Record<string, unknown> = {}): Record<string, any> {
    const win: FakeWindow = { postMessage: () => undefined, addEventListener: () => undefined };
    win.top = win;
    return {
        Object,
        Array,
        Reflect,
        Promise,
        Date,
        ["String"]: globalThis["String"],
        setTimeout,
        clearTimeout,
        ArrayBuffer,
        Uint8Array,
        DataView,
        WeakMap,
        TypeError,
        DOMException,
        MessagePort,
        MessageChannel,
        EventTarget,
        AbortSignal,
        AbortController,
        Proxy,
        crypto,
        window: win,
        ...overrides
    };
}

export function intrinsicsFor(realm: Record<string, any>): Intrinsics {
    const captured = captureIntrinsics(realm);
    if (!captured) throw new Error("test realm is missing a built-in");
    return captured;
}

// Byte helpers shared by the tests.
export const bytes = (...values: number[]) => new Uint8Array(values);
export const filled = (length: number, value = 7) => new Uint8Array(length).fill(value);
