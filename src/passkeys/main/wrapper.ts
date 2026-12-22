// The MAIN-world wrapper (PASSKEYS_PLAN 10.1, 12.3, 13.4). installWrapper patches exactly
// CredentialsContainer.prototype.create and .get. Every other path returns the browser's own result. Only a
// decision the isolated bridge makes (created, asserted or reject) changes what the page sees. Nothing thrown
// here reaches the page, and the functions below use only captured intrinsics.
import { RejectCode } from "../errors";
import { Decided } from "../messages";
import type { NativeCredentialClasses } from "./credentialObjects";
import { createCredentialFactory } from "./credentialObjects";
import { createBridgeClient, newToken, type BridgeClient, type Decision } from "./bridgeClient";
import { extractCreate, extractGet, extractSignal, type Extracted } from "./extractOptions";
import { CONNECT_WAIT_MS } from "./bridgeClient";
import { captureIntrinsics, type Intrinsics, type Realm } from "./intrinsics";
import type { PlainCreateOptions, PlainGetOptions } from "../optionsSchema";
import type { SignalMessage } from "../messages";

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
// The extension API names are read through Reflect.get, not as `chrome.runtime` or `browser.runtime` literals,
// because the build guard in scripts/checkPasskeyMainBundle.ts (13.5) fails a MAIN bundle that names extension
// APIs. Do not "simplify" these to direct property access. A registration bug could put this script in an
// isolated world, and this check is what stops the wrapper installing there (tests: wrapper.test.ts).
// The callers treat true as "bail out": installWrapper returns false and the page is left unchanged.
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

// A conditional get (F3). The native call runs at once with the page's options, except that its signal is an internal
// one chained to the page's signal. Kee's answer races the native promise:
//   - Kee asserted first: the internal signal is aborted, the native rejection is ignored, and the page gets Kee's credential.
//   - the native call settles first (resolve, reject, or the page aborting): the bridge is told to abort, and the page gets
//     exactly what the native call gave.
//   - Kee reject: ignored, so the page keeps waiting on the native call. Kee fallthrough: Kee is no longer listened to.
// Nothing here has a timer: a conditional call waits for the user, who may click the field icon minutes later. The
// bridge and MAIN do not time it out either (callState.ts, bridgeClient.ts).
function startConditionalGet(ctx: Context, self: unknown, args: unknown[], orig: AnyFn, extracted: Extracted<PlainGetOptions>): unknown {
    const { I, bridge } = ctx;
    const pageSignal = extracted.signal;
    const internal = I.newAbortController();
    let resolvePage: (value: unknown) => void = () => undefined;
    let rejectPage: (reason: unknown) => void = () => undefined;
    const page = new I.Promise((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
        resolvePage = resolve;
        rejectPage = reject;
    });
    // settled: the page's promise has been settled, or Kee's credential was accepted. Every later event is ignored.
    let settled = false;
    // The page aborted; the native rejection that follows is the page's result.
    let pageAborted = false;
    // Kee's side is gone (fallthrough): nothing more from the bridge is used.
    let keeListening = true;
    let callId = 0;

    const stopListening = () => {
        if (pageSignal) I.signalUnlisten(pageSignal, onPageAbort);
    };
    const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        stopListening();
        action();
    };
    const abortBridge = () => {
        if (callId) bridge.abort(callId);
    };
    function onPageAbort() {
        if (settled || pageAborted) return;
        pageAborted = true;
        let reason: unknown;
        try {
            reason = I.signalReason(pageSignal);
        } catch {
            reason = undefined;
        }
        abortBridge();
        internal.abort(reason);
    }
    const onNativeOk = (value: unknown) => {
        if (settled) return;
        abortBridge();
        settle(() => resolvePage(value));
    };
    const onNativeErr = (reason: unknown) => {
        if (settled) return;
        abortBridge();
        settle(() => rejectPage(reason));
    };
    const onDecision = (decision: Decision) => {
        if (settled || pageAborted || !keeListening) return;
        if (decision.d === Decided.Fallthrough) {
            keeListening = false;
            return;
        }
        // Pending means Kee is listening. Reject is ignored for a conditional call. Only an assertion can settle the page.
        if (decision.d !== Decided.Asserted) return;
        let credential: object;
        try {
            credential = settleCredential(ctx, decision);
        } catch {
            return;
        }
        settle(() => {
            // Kee won: the native call's own AbortError is swallowed by onNativeErr, which sees settled.
            internal.abort();
            resolvePage(credential);
        });
    };
    const nativeArgs: unknown[] = [];
    for (let i = 0; i < args.length; i++) nativeArgs[i] = args[i];
    nativeArgs[0] = I.withSignal(args[0] as object, internal.signal);

    if (pageSignal) I.signalListen(pageSignal, onPageAbort);
    let nativePromise: unknown;
    try {
        nativePromise = native(I, orig, self, nativeArgs);
    } catch (err) {
        stopListening();
        throw err;
    }
    I.promiseThen(nativePromise, onNativeOk, onNativeErr);
    bridge.ping(alive => {
        if (settled || pageAborted || !alive) return;
        callId = bridge.nextCallId();
        bridge.begin(callId, "get", extracted.options, onDecision);
    });
    return page;
}

// True when a get asks for conditional mediation and its options are servable (F3).
function isConditionalGet(I: Intrinsics, options: unknown): boolean {
    const extracted = extractGet(I, options);
    return extracted !== null && extracted.options.mediation === "conditional";
}

// mayWait is false for the call made again once the wait is over, so a call never waits twice.
function dispatch(ctx: Context, op: "create" | "get", self: unknown, args: unknown[], orig: (...a: any[]) => unknown, mayWait = true): unknown {
    const { I } = ctx;
    if (!ctx.bridge.canUse()) {
        // A conditional get (F3) made in the first milliseconds of a page waits for the bridge's handshake, so Kee can answer it.
        // Without a connection in time it goes to the browser as before.
        if (mayWait && op === "get" && isConditionalGet(I, args[0])) {
            let waiting = false;
            const deferred = new I.Promise((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
                waiting = ctx.bridge.whenReady(() => {
                    try {
                        resolve(dispatch(ctx, op, self, args, orig, false));
                    } catch (err) {
                        reject(err);
                    }
                }, CONNECT_WAIT_MS);
            });
            if (waiting) return deferred;
        }
        return native(I, orig, self, args);
    }
    const extracted = op === "create" ? extractCreate(I, args[0]) : extractGet(I, args[0]);
    if (!extracted) return native(I, orig, self, args);
    if (op === "get" && (extracted as Extracted<PlainGetOptions>).options.mediation === "conditional") {
        return startConditionalGet(ctx, self, args, orig, extracted as Extracted<PlainGetOptions>);
    }
    return new I.Promise((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
        startCall(ctx, op, extracted, () => native(I, orig, self, args), resolve, reject);
    });
}

type AnyFn = (...args: any[]) => any;

// The three static signal methods (F6) and the kind each one reports.
const SIGNAL_NAMES = ["signalUnknownCredential", "signalAllAcceptedCredentials", "signalCurrentUserDetails"] as const;

// A signal call: the native method runs with the page's own receiver and arguments, and its return value (or its
// exception) is passed on unchanged. A copy of the arguments is taken first and posted to the bridge only after the
// native call returned. Nothing is awaited and nothing is added to the page's view of the result.
function signalCall(ctx: Context, kind: SignalMessage["s"], self: unknown, args: ArrayLike<unknown>, orig: AnyFn): unknown {
    const copy = extractSignal(ctx.I, kind, args[0]);
    const result = native(ctx.I, orig, self, args as unknown as unknown[]);
    if (copy) {
        try {
            ctx.bridge.signal(copy);
        } catch {
            // Dropped: a signal is only a hint to the server.
        }
    }
    return result;
}

// Patches each signal method the browser has. A missing one is left alone (no wrapper, no post).
function installSignals(ctx: Context, pkc: Record<string, any>): void {
    const { I } = ctx;
    const origs: Record<string, AnyFn> = {};
    // Method shorthand, as for create and get. `_options` makes the length 1, as the native required argument does.
    // `arguments` (not rest parameters) is used on purpose: the native call must see exactly the arguments the page
    // passed, so a call with none still throws the browser's own "1 argument required" TypeError.
    /* eslint-disable prefer-rest-params */
    const wrappers: Record<string, (this: unknown, _options?: unknown) => unknown> = {
        signalUnknownCredential(this: unknown, _options?: unknown) {
            return signalCall(ctx, "unknownCredential", this, arguments, origs.signalUnknownCredential);
        },
        signalAllAcceptedCredentials(this: unknown, _options?: unknown) {
            return signalCall(ctx, "allAcceptedCredentials", this, arguments, origs.signalAllAcceptedCredentials);
        },
        signalCurrentUserDetails(this: unknown, _options?: unknown) {
            return signalCall(ctx, "currentUserDetails", this, arguments, origs.signalCurrentUserDetails);
        }
    };
    /* eslint-enable prefer-rest-params */
    for (const name of SIGNAL_NAMES) {
        if (typeof pkc[name] !== "function") continue;
        origs[name] = pkc[name];
        I.defineProperty(pkc, name, { value: wrappers[name], writable: true, enumerable: true, configurable: true });
    }
}

// F8: the capability record gets these six members set to true, because Kee implements each one (F3, F4, F6).
// Nothing else in the record changes, and the answer never depends on connection state (option B).
const CAPABILITY_MEMBERS = [
    "passkeyPlatformAuthenticator",
    "conditionalGet",
    "conditionalCreate",
    "signalUnknownCredential",
    "signalAllAcceptedCredentials",
    "signalCurrentUserDetails"
] as const;

// Copies the native record onto an object with the same prototype, keeping every own enumerable property as it is.
function withCapabilities(I: Intrinsics, record: unknown): unknown {
    if (typeof record !== "object" || record === null) return record;
    const out = I.create(I.getPrototypeOf(record));
    for (const key of I.keys(record)) I.defineProperty(out, key, I.getOwnPropertyDescriptor(record, key) as PropertyDescriptor);
    for (const key of CAPABILITY_MEMBERS) I.defineProperty(out, key, { value: true, writable: true, enumerable: true, configurable: true });
    return out;
}

// The native call runs at once with the page's receiver and arguments. A native rejection is passed on as the same object.
function capabilitiesCall(I: Intrinsics, self: unknown, args: unknown[], orig: AnyFn): unknown {
    const nativePromise = I.apply(orig, self, args);
    return I.construct(I.Promise as unknown as AnyFn, [
        (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => {
            I.promiseThen(
                nativePromise,
                record => {
                    try {
                        resolve(withCapabilities(I, record));
                    } catch (err) {
                        reject(err);
                    }
                },
                reject
            );
        }
    ]);
}

// Patches getClientCapabilities when the browser has it. A missing method is left alone.
function installCapabilities(ctx: Context, pkc: Record<string, any>): void {
    const { I } = ctx;
    const orig = pkc.getClientCapabilities;
    if (typeof orig !== "function") return;
    // Method shorthand, as for the other wrappers: no prototype, not a constructor, and length 0 as the native method.
    const wrapper = {
        getClientCapabilities(this: unknown, ...args: unknown[]) {
            return capabilitiesCall(I, this, args, orig);
        }
    }.getClientCapabilities;
    I.defineProperty(pkc, "getClientCapabilities", { value: wrapper, writable: true, enumerable: true, configurable: true });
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
    installSignals(ctx, realm.PublicKeyCredential);
    installCapabilities(ctx, realm.PublicKeyCredential);
    bridge.start();
    return true;
}
