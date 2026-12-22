import { afterEach, describe, expect, it } from "vitest";
import { HS_TAG } from "../../passkeys/main/bridgeClient";
import { installWrapper } from "../../passkeys/main/wrapper";
import { builtinRealm } from "./harness/mainRealm";

// F8 wrapper tests for PublicKeyCredential.getClientCapabilities. The page realm has a fake native method that
// resolves with a record (or rejects, or throws). The bridge is never acknowledged, so only the static patch matters.

const ORIGIN = "https://example.com";
const KEE_MEMBERS = ["passkeyPlatformAuthenticator", "conditionalGet", "conditionalCreate", "signalUnknownCredential", "signalAllAcceptedCredentials", "signalCurrentUserDetails"];

let openPorts: MessagePort[] = [];
afterEach(() => {
    for (const port of openPorts) port.close();
    openPorts = [];
});

interface RealmOptions {
    native?: boolean;
    top?: boolean;
    record?: unknown;
    reject?: unknown;
    throwWith?: unknown;
}

function makeRealm(options: RealmOptions = {}) {
    const calls: { self: unknown; args: unknown[] }[] = [];
    const window: any = {};
    window.top = options.top === false ? {} : window;
    window.addEventListener = () => undefined;
    window.postMessage = (msg: any, _origin: string, transfer: any[]) => {
        if (!msg || msg.$ !== HS_TAG) return;
        const port = transfer[0] as MessagePort;
        openPorts.push(port);
        port.start();
    };
    class PublicKeyCredential {}
    const pkc = PublicKeyCredential as any;
    if (options.native !== false) {
        // Method shorthand, so the fake has no prototype, as the browser's operations do not.
        const fake = {
            getClientCapabilities(this: unknown, ...args: unknown[]) {
                calls.push({ self: this, args });
                if (options.throwWith !== undefined) throw options.throwWith;
                if (options.reject !== undefined) return Promise.reject(options.reject);
                return Promise.resolve(
                    options.record ?? {
                        passkeyPlatformAuthenticator: false,
                        userVerifyingPlatformAuthenticator: false,
                        relatedOrigins: false,
                        hybridTransport: true,
                        conditionalGet: false,
                        conditionalCreate: false,
                        signalUnknownCredential: false,
                        signalAllAcceptedCredentials: false,
                        signalCurrentUserDetails: false
                    }
                );
            }
        };
        pkc.getClientCapabilities = fake.getClientCapabilities;
    }
    class CredentialsContainer {}
    const proto = CredentialsContainer.prototype as any;
    proto.create = function () {
        return Promise.resolve("native-create");
    };
    proto.get = function () {
        return Promise.resolve("native-get");
    };
    const realm = builtinRealm({
        window,
        isSecureContext: true,
        location: { origin: ORIGIN },
        PublicKeyCredential,
        AuthenticatorAttestationResponse: class {},
        AuthenticatorAssertionResponse: class {},
        CredentialsContainer
    });
    return { realm, pkc, calls };
}

describe("F8: getClientCapabilities installation", () => {
    it("F8: patches the method only when the browser has it, with the native attributes", () => {
        const { realm, pkc } = makeRealm();
        expect(installWrapper(realm)).toBe(true);
        const d = Object.getOwnPropertyDescriptor(pkc, "getClientCapabilities")!;
        expect(d.writable && d.enumerable && d.configurable).toBe(true);
        expect(d.value.name).toBe("getClientCapabilities");
        expect(d.value.length).toBe(0);
        expect(d.value.toString()).toContain("getClientCapabilities");
        expect("prototype" in d.value).toBe(false);
        expect(() => new d.value()).toThrow();
    });

    it("F8: leaves the method alone when the browser does not have it", () => {
        const { realm, pkc } = makeRealm({ native: false });
        expect(installWrapper(realm)).toBe(true);
        expect(pkc.getClientCapabilities).toBeUndefined();
    });

    it("F8: does not patch the method outside the top frame", () => {
        const { realm, pkc, calls } = makeRealm({ top: false });
        const before = pkc.getClientCapabilities;
        expect(installWrapper(realm)).toBe(false);
        expect(pkc.getClientCapabilities).toBe(before);
        expect(calls).toHaveLength(0);
    });
});

describe("F8: getClientCapabilities answers", () => {
    it("F8: calls the native method with the same receiver and arguments", async () => {
        const { realm, pkc, calls } = makeRealm();
        installWrapper(realm);
        const returned = pkc.getClientCapabilities("extra");
        expect(returned).toBeInstanceOf(Promise);
        expect(calls).toHaveLength(1);
        expect(calls[0].self).toBe(pkc);
        expect(calls[0].args).toEqual(["extra"]);
        await returned;
    });

    it("F8: resolves with the native members, the six Kee members set to true, and the others unchanged", async () => {
        const { realm, pkc } = makeRealm();
        installWrapper(realm);
        const answer = await pkc.getClientCapabilities();
        expect(Object.keys(answer)).toEqual([
            "passkeyPlatformAuthenticator",
            "userVerifyingPlatformAuthenticator",
            "relatedOrigins",
            "hybridTransport",
            "conditionalGet",
            "conditionalCreate",
            "signalUnknownCredential",
            "signalAllAcceptedCredentials",
            "signalCurrentUserDetails"
        ]);
        for (const member of KEE_MEMBERS) expect(answer[member], member).toBe(true);
        expect(answer.userVerifyingPlatformAuthenticator).toBe(false);
        expect(answer.relatedOrigins).toBe(false);
        expect(answer.hybridTransport).toBe(true);
        expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
    });

    it("F8: adds the six members when the native record does not have them", async () => {
        const { realm, pkc } = makeRealm({ record: { hybridTransport: true } });
        installWrapper(realm);
        expect(await pkc.getClientCapabilities()).toEqual({ hybridTransport: true, ...Object.fromEntries(KEE_MEMBERS.map(m => [m, true])) });
    });

    it("F8: does not change isUserVerifyingPlatformAuthenticatorAvailable or any other static", () => {
        const { realm, pkc } = makeRealm();
        pkc.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
        const before = pkc.isUserVerifyingPlatformAuthenticatorAvailable;
        installWrapper(realm);
        expect(pkc.isUserVerifyingPlatformAuthenticatorAvailable).toBe(before);
    });

    it("F8: rejects with the same object when the native promise rejects", async () => {
        const failure = new TypeError("native refused");
        const { realm, pkc } = makeRealm({ reject: failure });
        installWrapper(realm);
        let caught: unknown;
        try {
            await pkc.getClientCapabilities();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBe(failure);
    });

    it("F8: throws the native exception unchanged, as the same object", () => {
        const failure = new TypeError("native threw");
        const { realm, pkc } = makeRealm({ throwWith: failure });
        installWrapper(realm);
        let caught: unknown;
        try {
            pkc.getClientCapabilities();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBe(failure);
    });
});
