// Built-ins for the MAIN-world script, captured once at start (PASSKEYS_PLAN 12.1). The entry point calls
// captureIntrinsics before the page can run anything. Later code uses these references only, so changes a
// page makes to Array.prototype, Promise, Reflect, JSON, the typed-array prototypes or the event APIs have
// no effect on the wrapper. Pure apart from reading the realm object it is given.
//
// Residual (accepted, spec 12.1): the shared parsers the MAIN script also uses (optionsSchema.ts, base64url.ts)
// call global built-ins such as Object.getPrototypeOf, Reflect.ownKeys and Number.isInteger at call time, not
// these captured intrinsics. A page that changes those built-ins could therefore affect parsing in the MAIN world.
// That is accepted: the bridge and the background validate every value again before anything is decided, so a
// tampered parse can only cause a fall-through or a rejection that the page could already cause, not a forged
// credential or a bypassed consent step. Do not rely on these captured intrinsics for anything that is not re-checked.

type AnyFn = (...args: any[]) => any;

export interface Intrinsics {
    apply: (fn: AnyFn, self: unknown, args: ArrayLike<unknown>) => any;
    construct: (ctor: AnyFn, args: unknown[]) => any;
    defineProperty: (target: object, key: PropertyKey, desc: PropertyDescriptor) => void;
    getOwnPropertyDescriptor: (target: object, key: PropertyKey) => PropertyDescriptor | undefined;
    getPrototypeOf: (target: object) => object | null;
    create: (proto: object | null) => any;
    isArray: (value: unknown) => boolean;
    keys: (target: object) => string[];
    now: () => number;
    stringSlice: (value: string, end: number) => string;
    setTimer: (fn: () => void, ms: number) => unknown;
    clearTimer: (id: unknown) => void;
    randomBytes: (length: number) => Uint8Array;
    windowPostMessage: (message: unknown, targetOrigin: string, transfer: unknown[]) => void;
    Promise: PromiseConstructor;
    DOMException: new (message: string, name: string) => Error;
    TypeError: new (message: string) => Error;
    MessageChannel: new () => { port1: MessagePortLike; port2: MessagePortLike };
    ArrayBuffer: new (length: number) => ArrayBuffer;
    Uint8Array: new (...args: any[]) => Uint8Array;
    arrayBufferByteLength: (value: unknown) => number;
    typedArrayBuffer: (value: unknown) => unknown;
    typedArrayByteOffset: (value: unknown) => number;
    typedArrayByteLength: (value: unknown) => number;
    dataViewBuffer: (value: unknown) => unknown;
    dataViewByteOffset: (value: unknown) => number;
    dataViewByteLength: (value: unknown) => number;
    weakMapGet: (map: WeakMap<object, unknown>, key: unknown) => unknown;
    weakMapSet: (map: WeakMap<object, unknown>, key: unknown, value: unknown) => void;
    newWeakMap: () => WeakMap<object, unknown>;
    portPost: (port: MessagePortLike, message: unknown) => void;
    portStart: (port: MessagePortLike) => void;
    portClose: (port: MessagePortLike) => void;
    portListen: (port: MessagePortLike, listener: (event: { data: unknown }) => void) => void;
    signalAborted: (signal: unknown) => boolean;
    signalReason: (signal: unknown) => unknown;
    signalListen: (signal: object, listener: () => void) => void;
    signalUnlisten: (signal: object, listener: () => void) => void;
    // F3: an internal AbortController for a conditional get. Its signal is handed to the native call.
    newAbortController: () => { signal: object; abort: (reason?: unknown) => void };
    // F3: the page's options object, read through a proxy in which only `signal` is replaced.
    withSignal: (options: object, signal: object) => object;
    // F3: attaches callbacks to a native promise with the captured Promise.prototype.then.
    promiseThen: (promise: unknown, onFulfilled: (value: unknown) => void, onRejected: (reason: unknown) => void) => void;
}

export interface MessagePortLike {
    postMessage: (message: unknown, transfer?: unknown[]) => void;
    start: () => void;
    close: () => void;
}

// The subset of a realm the wrapper needs. In the IIFE this is globalThis; tests pass a fake.
export type Realm = Record<string, any>;

function getterOf(target: object | undefined, name: string): AnyFn | null {
    if (!target) return null;
    const desc = Object.getOwnPropertyDescriptor(target, name);
    return desc && typeof desc.get === "function" ? desc.get : null;
}

function methodOf(target: object | undefined, name: string): AnyFn | null {
    if (!target) return null;
    const fn = (target as Record<string, unknown>)[name];
    return typeof fn === "function" ? (fn as AnyFn) : null;
}

// Returns the intrinsics, or null when a required built-in is missing (the script then does nothing).
export function captureIntrinsics(realm: Realm): Intrinsics | null {
    const apply = Reflect.apply;
    const construct = Reflect.construct;
    const ArrayBufferCtor = realm.ArrayBuffer;
    const Uint8ArrayCtor = realm.Uint8Array;
    const typedArrayProto = Object.getPrototypeOf(Uint8ArrayCtor.prototype);
    const dataViewProto = realm.DataView?.prototype;
    const abByteLength = getterOf(ArrayBufferCtor.prototype, "byteLength");
    const taBuffer = getterOf(typedArrayProto, "buffer");
    const taByteOffset = getterOf(typedArrayProto, "byteOffset");
    const taByteLength = getterOf(typedArrayProto, "byteLength");
    const dvBuffer = getterOf(dataViewProto, "buffer");
    const dvByteOffset = getterOf(dataViewProto, "byteOffset");
    const dvByteLength = getterOf(dataViewProto, "byteLength");
    const weakMapCtor = realm.WeakMap;
    const wmGet = methodOf(weakMapCtor?.prototype, "get");
    const wmSet = methodOf(weakMapCtor?.prototype, "set");
    const crypto = realm.crypto;
    const getRandomValues = methodOf(crypto, "getRandomValues");
    const pmProto = realm.MessagePort?.prototype;
    const pmPost = methodOf(pmProto, "postMessage");
    const pmStart = methodOf(pmProto, "start");
    const pmClose = methodOf(pmProto, "close");
    const etAdd = methodOf(realm.EventTarget?.prototype, "addEventListener");
    const etRemove = methodOf(realm.EventTarget?.prototype, "removeEventListener");
    const signalAbortedGetter = getterOf(realm.AbortSignal?.prototype, "aborted");
    const signalReasonGetter = getterOf(realm.AbortSignal?.prototype, "reason");
    const windowFn = realm.window;
    const winPost = methodOf(windowFn, "postMessage");
    const dateNow = realm.Date?.now;
    const setTimeoutFn = realm.setTimeout;
    const clearTimeoutFn = realm.clearTimeout;
    const sliceFn = realm.String?.prototype?.slice;
    const abortCtor = realm.AbortController;
    const abortMethod = methodOf(abortCtor?.prototype, "abort");
    const abortSignalGetter = getterOf(abortCtor?.prototype, "signal");
    const proxyCtor = realm.Proxy;
    const reflectObj = realm.Reflect;
    const reflectGet = reflectObj?.get;
    const promiseThenFn = methodOf(realm.Promise?.prototype, "then");
    const required = [
        abByteLength, taBuffer, taByteOffset, taByteLength, dvBuffer, dvByteOffset, dvByteLength, wmGet, wmSet,
        getRandomValues, sliceFn, pmPost, pmStart, pmClose, etAdd, etRemove, signalAbortedGetter, signalReasonGetter,
        winPost, dateNow, setTimeoutFn, clearTimeoutFn, realm.Promise, realm.DOMException,
        realm.MessageChannel, ArrayBufferCtor, Uint8ArrayCtor, weakMapCtor, realm.TypeError,
        abortCtor, abortMethod, abortSignalGetter, proxyCtor, reflectGet, promiseThenFn
    ];
    if (required.some(v => v === null || v === undefined)) return null;
    const cryptoObj = crypto;
    const objectCtor = realm.Object;
    const objectCreate = objectCtor.create;
    const objectDefine = objectCtor.defineProperty;
    const objectKeys = objectCtor.keys;
    const gopd = objectCtor.getOwnPropertyDescriptor;
    const gpo = objectCtor.getPrototypeOf;
    const arrayIsArray = realm.Array.isArray;
    const sendPort = (port: MessagePortLike, message: unknown, transfer?: unknown[]) =>
        apply(pmPost as AnyFn, port, transfer ? [message, transfer] : [message]);
    return {
        apply,
        construct,
        defineProperty: (target, key, desc) => { apply(objectDefine, objectCtor, [target, key, desc]); },
        getOwnPropertyDescriptor: (target, key) => apply(gopd, objectCtor, [target, key]),
        getPrototypeOf: target => apply(gpo, objectCtor, [target]),
        create: proto => apply(objectCreate, objectCtor, [proto]),
        isArray: value => apply(arrayIsArray, realm.Array, [value]),
        keys: target => apply(objectKeys, objectCtor, [target]),
        now: () => apply(dateNow as AnyFn, realm.Date, []),
        stringSlice: (value, end) => apply(sliceFn as AnyFn, value, [0, end]),
        setTimer: (fn, ms) => apply(setTimeoutFn as AnyFn, realm, [fn, ms]),
        clearTimer: id => { apply(clearTimeoutFn as AnyFn, realm, [id]); },
        randomBytes: length => {
            const out = new Uint8ArrayCtor(length);
            apply(getRandomValues as AnyFn, cryptoObj, [out]);
            return out;
        },
        windowPostMessage: (message, targetOrigin, transfer) => {
            apply(winPost as AnyFn, windowFn, [message, targetOrigin, transfer]);
        },
        Promise: realm.Promise,
        DOMException: realm.DOMException,
        TypeError: realm.TypeError,
        MessageChannel: realm.MessageChannel,
        ArrayBuffer: ArrayBufferCtor,
        Uint8Array: Uint8ArrayCtor,
        arrayBufferByteLength: value => apply(abByteLength as AnyFn, value, []),
        typedArrayBuffer: value => apply(taBuffer as AnyFn, value, []),
        typedArrayByteOffset: value => apply(taByteOffset as AnyFn, value, []),
        typedArrayByteLength: value => apply(taByteLength as AnyFn, value, []),
        dataViewBuffer: value => apply(dvBuffer as AnyFn, value, []),
        dataViewByteOffset: value => apply(dvByteOffset as AnyFn, value, []),
        dataViewByteLength: value => apply(dvByteLength as AnyFn, value, []),
        weakMapGet: (map, key) => apply(wmGet as AnyFn, map, [key]),
        weakMapSet: (map, key, value) => { apply(wmSet as AnyFn, map, [key, value]); },
        newWeakMap: () => new weakMapCtor(),
        portPost: sendPort,
        portStart: port => { apply(pmStart as AnyFn, port, []); },
        portClose: port => { apply(pmClose as AnyFn, port, []); },
        portListen: (port, listener) => { apply(etAdd as AnyFn, port, ["message", listener]); },
        signalAborted: signal => apply(signalAbortedGetter as AnyFn, signal, []),
        signalReason: signal => apply(signalReasonGetter as AnyFn, signal, []),
        signalListen: (signal, listener) => { apply(etAdd as AnyFn, signal, ["abort", listener, { once: true }]); },
        signalUnlisten: (signal, listener) => { apply(etRemove as AnyFn, signal, ["abort", listener]); },
        newAbortController: () => {
            const controller = construct(abortCtor as AnyFn, []);
            return {
                signal: apply(abortSignalGetter as AnyFn, controller, []),
                abort: reason => { apply(abortMethod as AnyFn, controller, [reason]); }
            };
        },
        withSignal: (options, signal) => {
            // Only the `get` trap is set, so every other property is read by the native call exactly as before.
            const handler = {
                get: (target: object, key: PropertyKey) => (key === "signal" ? signal : apply(reflectGet as AnyFn, reflectObj, [target, key]))
            };
            return construct(proxyCtor as AnyFn, [options, handler]);
        },
        promiseThen: (promise, onFulfilled, onRejected) => { apply(promiseThenFn as AnyFn, promise, [onFulfilled, onRejected]); }
    };
}
