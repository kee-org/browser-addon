import { afterEach, describe, expect, it } from "vitest";
import { HS_TAG } from "../../passkeys/main/bridgeClient";
import { installWrapper } from "../../passkeys/main/wrapper";
import { builtinRealm } from "./harness/mainRealm";

// F6 wrapper tests for the three static signal methods. The page realm has fake native signal methods that record
// their receiver and arguments, and can throw or change their arguments. The bridge is simulated over real Node
// MessagePorts, as in wrapper.test.ts, and records every signal the wrapper posts.

const ORIGIN = "https://example.com";
const NAMES = ["signalUnknownCredential", "signalAllAcceptedCredentials", "signalCurrentUserDetails"] as const;
let openPorts: MessagePort[] = [];
afterEach(() => {
    for (const port of openPorts) port.close();
    openPorts = [];
});

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

interface RealmOptions {
    names?: readonly string[];
    ack?: boolean;
    top?: boolean;
    // A native method throws this value instead of resolving.
    throwWith?: Partial<Record<(typeof NAMES)[number], unknown>>;
    // Runs inside the native method, before it returns (it may change the arguments the page passed).
    onNative?: (args: unknown[]) => void;
}

function makeRealm(options: RealmOptions = {}) {
    const names = options.names ?? NAMES;
    const posted: any[] = [];
    const calls: Record<string, { self: unknown; args: unknown[] }[]> = {};
    const window: any = {};
    window.top = options.top === false ? {} : window;
    window.addEventListener = () => undefined;
    window.postMessage = (msg: any, _origin: string, transfer: any[]) => {
        if (!msg || msg.$ !== HS_TAG || options.ack === false) return;
        const port = transfer[0] as MessagePort;
        openPorts.push(port);
        port.addEventListener("message", (event: any) => {
            if (event.data.k === "ping") port.postMessage({ v: 1, tok: msg.tok, k: "pong", n: event.data.n });
            if (event.data.k === "signal") posted.push(event.data);
        });
        port.start();
        port.postMessage({ v: 1, tok: msg.tok, k: "ack" });
    };
    class PublicKeyCredential {}
    const pkc = PublicKeyCredential as any;
    for (const name of names) {
        calls[name] = [];
        // Method shorthand, so the fake has no prototype, as the browser's operations do not.
        const fake = {
            [name](this: unknown, ...args: unknown[]) {
                calls[name].push({ self: this, args });
                options.onNative?.(args);
                const thrown = options.throwWith?.[name as (typeof NAMES)[number]];
                if (thrown !== undefined) throw thrown;
                return Promise.resolve(undefined);
            }
        };
        pkc[name] = fake[name];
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
    return { realm, pkc, calls, posted };
}

const CREDENTIAL = "AQIDBAUGBwgJCgsMDQ4PEA";
const unknownOpts = () => ({ rpId: "example.com", credentialId: CREDENTIAL });

describe("signal methods: installation", () => {
    it("patches each static method the browser has, with the native attributes", () => {
        const { realm, pkc } = makeRealm();
        expect(installWrapper(realm)).toBe(true);
        for (const name of NAMES) {
            const d = Object.getOwnPropertyDescriptor(pkc, name)!;
            expect(d.writable && d.enumerable && d.configurable, name).toBe(true);
            expect(d.value.name, name).toBe(name);
            expect(d.value.length, name).toBe(1);
            expect("prototype" in d.value, name).toBe(false);
            expect(() => new d.value(), name).toThrow();
        }
    });

    it("leaves a missing static method alone", () => {
        const { realm, pkc } = makeRealm({ names: ["signalUnknownCredential"] });
        expect(installWrapper(realm)).toBe(true);
        expect(pkc.signalAllAcceptedCredentials).toBeUndefined();
        expect(pkc.signalCurrentUserDetails).toBeUndefined();
        expect(pkc.signalUnknownCredential.name).toBe("signalUnknownCredential");
    });

    it("does not patch the signal methods outside the top frame", () => {
        const { realm, pkc, calls } = makeRealm({ top: false });
        const before = pkc.signalUnknownCredential;
        expect(installWrapper(realm)).toBe(false);
        expect(pkc.signalUnknownCredential).toBe(before);
        expect(calls.signalUnknownCredential).toHaveLength(0);
    });
});

describe("signal methods: the native call", () => {
    it("calls the native method with the same receiver and arguments and returns its promise unchanged", async () => {
        const { realm, pkc, calls } = makeRealm({ ack: false });
        installWrapper(realm);
        const opts = unknownOpts();
        const returned = pkc.signalUnknownCredential(opts, "extra");
        expect(returned).toBeInstanceOf(Promise);
        expect(calls.signalUnknownCredential).toHaveLength(1);
        const [call] = calls.signalUnknownCredential;
        expect(call.self).toBe(pkc);
        expect(call.args[0]).toBe(opts);
        expect(call.args[1]).toBe("extra");
        expect(await returned).toBeUndefined();
    });

    it("lets a native exception through as the same object, and posts nothing for it", async () => {
        const failure = new TypeError("native refused");
        const { realm, pkc, posted } = makeRealm({ throwWith: { signalUnknownCredential: failure } });
        installWrapper(realm);
        await tick();
        let caught: unknown;
        try {
            pkc.signalUnknownCredential(unknownOpts());
        } catch (err) {
            caught = err;
        }
        expect(caught).toBe(failure);
        await tick();
        expect(posted).toHaveLength(0);
    });

    it("posts nothing before the bridge is established, and the native call still runs", () => {
        const { realm, pkc, calls } = makeRealm({ ack: false });
        installWrapper(realm);
        expect(() => pkc.signalUnknownCredential(unknownOpts())).not.toThrow();
        expect(calls.signalUnknownCredential).toHaveLength(1);
    });
});

describe("signal methods: what is posted", () => {
    it("posts a copy of an unknown-credential signal to the bridge", async () => {
        const { realm, pkc, posted } = makeRealm();
        installWrapper(realm);
        await tick();
        pkc.signalUnknownCredential(unknownOpts());
        await tick();
        expect(posted).toEqual([{ v: 1, tok: expect.any(String), k: "signal", s: "unknownCredential", rpId: "example.com", credentialId: CREDENTIAL }]);
    });

    it("posts the accepted ids of an all-accepted signal as a list of strings", async () => {
        const { realm, pkc, posted } = makeRealm();
        installWrapper(realm);
        await tick();
        pkc.signalAllAcceptedCredentials({ rpId: "example.com", userId: "AQ", allAcceptedCredentialIds: [CREDENTIAL] });
        await tick();
        expect(posted[0]).toMatchObject({ s: "allAcceptedCredentials", rpId: "example.com", userId: "AQ", acceptedCredentialIds: [CREDENTIAL] });
    });

    it("posts user details, and leaves out a displayName that is absent or undefined", async () => {
        const { realm, pkc, posted } = makeRealm();
        installWrapper(realm);
        await tick();
        pkc.signalCurrentUserDetails({ rpId: "example.com", userId: "AQ", name: "alice" });
        pkc.signalCurrentUserDetails({ rpId: "example.com", userId: "AQ", name: "bob", displayName: undefined });
        pkc.signalCurrentUserDetails({ rpId: "example.com", userId: "AQ", name: "carol", displayName: "Carol" });
        await tick();
        expect(posted).toHaveLength(3);
        expect(posted[0]).toMatchObject({ s: "currentUserDetails", name: "alice" });
        expect("displayName" in posted[0]).toBe(false);
        expect("displayName" in posted[1]).toBe(false);
        expect(posted[2]).toMatchObject({ name: "carol", displayName: "Carol" });
    });

    it("takes the copy before the native call, so a change the native method makes is not posted", async () => {
        const opts: any = unknownOpts();
        const { realm, pkc, posted } = makeRealm({
            onNative: args => {
                (args[0] as any).rpId = "evil.example";
            }
        });
        installWrapper(realm);
        await tick();
        pkc.signalUnknownCredential(opts);
        await tick();
        expect(opts.rpId).toBe("evil.example");
        expect(posted[0].rpId).toBe("example.com");
    });

    it("posts nothing for a bad argument, a wrong type, a list over the cap or an accessor, and still calls the native method", async () => {
        const { realm, pkc, calls, posted } = makeRealm();
        installWrapper(realm);
        await tick();
        pkc.signalUnknownCredential({ rpId: "example.com" });
        pkc.signalUnknownCredential({ rpId: 7, credentialId: CREDENTIAL });
        pkc.signalAllAcceptedCredentials({ rpId: "example.com", userId: "AQ", allAcceptedCredentialIds: "AQ" });
        pkc.signalAllAcceptedCredentials({ rpId: "example.com", userId: "AQ", allAcceptedCredentialIds: [1] });
        pkc.signalAllAcceptedCredentials({ rpId: "example.com", userId: "AQ", allAcceptedCredentialIds: new Array(257).fill(CREDENTIAL) });
        pkc.signalCurrentUserDetails({ rpId: "example.com", userId: "AQ", name: "alice", displayName: 3 });
        let reads = 0;
        pkc.signalCurrentUserDetails({
            rpId: "example.com",
            userId: "AQ",
            get name() {
                reads++;
                return "alice";
            }
        });
        await tick();
        expect(posted).toHaveLength(0);
        expect(reads).toBe(0);
        expect(calls.signalUnknownCredential).toHaveLength(2);
        expect(calls.signalAllAcceptedCredentials).toHaveLength(3);
        expect(calls.signalCurrentUserDetails).toHaveLength(2);
    });
});
