// The MAIN-world wrapper (PASSKEYS_PLAN 10.1, 12.3, 13.4). installWrapper patches exactly
// CredentialsContainer.prototype.create and .get. Every other path returns the browser's own result. Only a
// decision the isolated bridge makes (created, asserted or reject) changes what the page sees. Nothing thrown
// here reaches the page, and the functions below use only captured intrinsics.
import { RejectCode } from "../errors";
import { Decided } from "../messages";
import type { NativeCredentialClasses } from "./credentialObjects";
import { createCredentialFactory } from "./credentialObjects";
import { createBridgeClient, newToken, type BridgeClient, type Decision } from "./bridgeClient";
import { extractCreate, extractGet, type Extracted } from "./extractOptions";
import { captureIntrinsics, type Intrinsics, type Realm } from "./intrinsics";
import type { PlainCreateOptions, PlainGetOptions } from "../optionsSchema";

// Fixed page-visible messages for each rejection code. They never contain text from Kee.
const REJECT_MESSAGES: Record<string, string> = {
    NotAllowedError: "The operation either timed out or was not allowed.",
    InvalidStateError: "The user attempted to register an authenticator that contains one of the credentials already registered with the relying party.",
    AbortError: "The operation was aborted.",
    SecurityError: "The operation is insecure."
};

interface Context {
    I: Intrinsics;
    bridge: BridgeClient;
    credentials: ReturnType<typeof createCredentialFactory>;
}

// True when this script runs in an extension's isolated world rather than the page's MAIN world (13.4).
// The extension API names are read through Reflect.get so the build guard (13.5) sees no literal references.
export function inIsolatedWorld(realm: Realm): boolean {
    const hasId = (name: string) => {
        const api = Reflect.get(realm, name);
        if (!api || typeof api !== "object") return false;
        const runtime = Reflect.get(api, "runtime");
        return Boolean(runtime && Reflect.get(runtime, "id"));
    };
    const window = realm.window;
    return hasId("chrome") || hasId("browser") || typeof Reflect.get(window, "wrappedJSObject") !== "undefined";
}

function rejectWith(I: Intrinsics, code: string): unknown {
    return new I.DOMException(REJECT_MESSAGES[code], code);
}

// Runs the native function with the original receiver and arguments (the fall-through path).
function native(I: Intrinsics, orig: (...args: any[]) => unknown, self: unknown, args: unknown[]): unknown {
    return I.apply(orig, self, args);
}

// Builds the page-visible credential from a created or asserted decision.
function settleCredential(ctx: Context, decision: Decision): object {
    if (decision.d === Decided.Created) return ctx.credentials.created(decision);
    if (decision.d === Decided.Asserted) return ctx.credentials.asserted(decision);
    throw new Error("not a credential decision");
}

function startCall(
    ctx: Context,
    op: "create" | "get",
    extracted: Extracted<PlainCreateOptions | PlainGetOptions>,
    runNative: () => unknown,
    resolve: (value: unknown) => void,
    reject: (reason: unknown) => void
): void {
    const { I, bridge } = ctx;
    let settled = false;
    let callId = 0;
    const signal = extracted.signal;
    const onAbort = () => {
        if (settled) return;
        let reason: unknown;
        try {
            reason = I.signalReason(signal);
        } catch {
            reason = undefined;
        }
        if (callId) bridge.abort(callId);
        finish(() => reject(reason === undefined ? rejectWith(I, "AbortError") : reason));
    };
    const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        if (signal) I.signalUnlisten(signal, onAbort);
        action();
    };
    const fallThrough = () => finish(() => {
        try {
            resolve(runNative());
        } catch (err) {
            reject(err);
        }
    });
    const onDecision = (decision: Decision) => {
        if (decision.d === Decided.Pending) return;
        if (settled) return;
        if (decision.d === Decided.Fallthrough) return fallThrough();
        if (decision.d === Decided.Reject) return finish(() => reject(rejectWith(I, decision.code)));
        finish(() => {
            try {
                resolve(settleCredential(ctx, decision));
            } catch {
                reject(rejectWith(I, RejectCode.NotAllowed));
            }
        });
    };
    if (signal) I.signalListen(signal, onAbort);
    bridge.ping(alive => {
        if (settled) return;
        if (!alive) return fallThrough();
        callId = bridge.nextCallId();
        bridge.begin(callId, op, extracted.options, onDecision);
    });
}

function dispatch(ctx: Context, op: "create" | "get", self: unknown, args: unknown[], orig: (...a: any[]) => unknown): unknown {
    const { I } = ctx;
    if (!ctx.bridge.canUse()) return native(I, orig, self, args);
    const extracted = op === "create" ? extractCreate(I, args[0]) : extractGet(I, args[0]);
    if (!extracted) return native(I, orig, self, args);
    return new I.Promise((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
        startCall(ctx, op, extracted, () => native(I, orig, self, args), resolve, reject);
    });
}

// Installs the wrapper in the page's MAIN world. Returns false (and changes nothing) when the page cannot use
// it: not the top frame, not a secure context, no WebAuthn, or a built-in is missing.
export function installWrapper(realm: Realm): boolean {
    if (inIsolatedWorld(realm)) return false;
    const I = captureIntrinsics(realm);
    if (!I) return false;
    const win = realm.window;
    if (!win || win.top !== win || realm.isSecureContext !== true) return false;
    const PublicKeyCredential = realm.PublicKeyCredential;
    const proto = realm.CredentialsContainer?.prototype;
    if (!PublicKeyCredential || !proto || typeof proto.create !== "function" || typeof proto.get !== "function") return false;
    const origin = realm.location?.origin;
    if (typeof origin !== "string") return false;
    const bridge = createBridgeClient(I, origin, newToken(I));
    const classes: NativeCredentialClasses = {
        PublicKeyCredential,
        AuthenticatorAttestationResponse: realm.AuthenticatorAttestationResponse,
        AuthenticatorAssertionResponse: realm.AuthenticatorAssertionResponse
    };
    const ctx: Context = { I, bridge, credentials: createCredentialFactory(I, classes) };
    const origCreate = proto.create;
    const origGet = proto.get;
    // Method shorthand: no prototype, not a constructor, and length 0 with the native names.
    const wrappers = {
        create(this: unknown, ...args: unknown[]) {
            return dispatch(ctx, "create", this, args, origCreate);
        },
        get(this: unknown, ...args: unknown[]) {
            return dispatch(ctx, "get", this, args, origGet);
        }
    };
    for (const name of ["create", "get"] as const) {
        I.defineProperty(proto, name, { value: wrappers[name], writable: true, enumerable: true, configurable: true });
    }
    bridge.start();
    return true;
}
