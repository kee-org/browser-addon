import PublicSuffixList from "@gorhill/publicsuffixlist";
import punycode from "punycode/";
import { beforeAll, describe, expect, it } from "vitest";
import { base64urlDecode } from "../../passkeys/base64url";
import { SIGNALS_PER_RP_MAX, SIGNALS_PER_RP_WINDOW_MS, SignalLimiter } from "../../background/passkeys/limits";
import { createSignalHandler, type SignalEnv } from "../../background/passkeys/signals";
import { signalPasskeysRpc } from "../../background/passkeys/passkeyRpc";
import type { SignalMessage } from "../../passkeys/messages";
import { pslData } from "../../common/PublicSuffixListData";

// F6 background tests: a signal from a bridge is validated (sender, settings, RP ID), rate limited per (origin,
// RP ID), and sent as SignalPasskeys to every admitted session, each with its own request id. The clock and the
// random source are injected, so the limit is tested without timers.

const ID = "keeid";
const CREDENTIAL = "AQIDBAUGBwgJCgsMDQ4PEA";
const USER = "AQIDBA";

let psl: typeof PublicSuffixList;
beforeAll(() => {
    psl = PublicSuffixList;
    psl.parse(pslData, punycode.toASCII);
});

const sender = (url = "https://login.example.com/path") => ({
    id: ID,
    url,
    origin: new URL(url).origin,
    frameId: 0,
    documentLifecycle: "active",
    tab: { id: 7, windowId: 3, active: true }
});

interface Harness {
    env: SignalEnv;
    sent: { session: string; method: string; params: unknown[] }[];
    logs: { level: string; message: string }[];
    clock: { now: number };
    enabled: { value: boolean; siteDisabled: boolean };
    sessions: { name: string; features: string[] }[];
    counter: { n: number };
}

function harness(): Harness {
    const h: Harness = {
        env: undefined as unknown as SignalEnv,
        sent: [],
        logs: [],
        clock: { now: 1_000_000 },
        enabled: { value: true, siteDisabled: false },
        sessions: [{ name: "websocket", features: [] }, { name: "event", features: [] }],
        counter: { n: 0 }
    };
    h.env = {
        runtimeId: ID,
        now: () => h.clock.now,
        random: (length: number) => new Uint8Array(length).fill(++h.counter.n),
        psl,
        settings: () => ({ enabled: h.enabled.value, siteDisabled: () => h.enabled.siteDisabled }),
        sessions: () => h.sessions.map(s => ({ features: () => s.features, name: s.name }) as any),
        rpcSend: async (session: any, method: string, params: unknown[]) => {
            h.sent.push({ session: session.name, method, params });
            return [{ resultWrapper: { result: {}, error: null } }];
        },
        log: (level, message) => h.logs.push({ level, message })
    } as SignalEnv;
    return h;
}

const unknown = (rpId = "example.com"): SignalMessage => ({ s: "unknownCredential", rpId, credentialId: CREDENTIAL });

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("signal delivery (F6)", () => {
    it("sends SignalPasskeys with the origin of the sender, to every admitted session, each with its own request id", async () => {
        const h = harness();
        createSignalHandler(h.env)(sender(), unknown());
        await flush();
        expect(h.sent).toHaveLength(2);
        expect(h.sent.map(s => s.session)).toEqual(["websocket", "event"]);
        for (const call of h.sent) {
            expect(call.method).toBe("SignalPasskeys");
            expect(call.params).toEqual([{ requestId: expect.any(String), rpId: "example.com", origin: "https://login.example.com", kind: "unknownCredential", credentialId: CREDENTIAL }]);
        }
        const [a, b] = h.sent.map(s => (s.params[0] as any).requestId);
        expect(a).not.toBe(b);
        expect(base64urlDecode(a, 16, 16)).not.toBeNull();
    });

    it("sends only the members of the signal's kind", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        handler(sender(), { s: "allAcceptedCredentials", rpId: "example.com", userId: USER, acceptedCredentialIds: [CREDENTIAL] });
        handler(sender(), { s: "currentUserDetails", rpId: "example.com", userId: USER, name: "alice" });
        handler(sender(), { s: "currentUserDetails", rpId: "example.com", userId: USER, name: "alice", displayName: "Alice" });
        await flush();
        const [allAccepted, details, withDisplay] = h.sent.filter(s => s.session === "websocket").map(s => s.params[0] as any);
        expect(allAccepted).toMatchObject({ kind: "allAcceptedCredentials", userHandle: USER, acceptedCredentialIds: [CREDENTIAL] });
        expect("credentialId" in allAccepted).toBe(false);
        expect(details).toMatchObject({ kind: "currentUserDetails", userHandle: USER, name: "alice" });
        expect("displayName" in details).toBe(false);
        expect(withDisplay).toMatchObject({ displayName: "Alice" });
    });

    it("sends nothing when the setting is off or the site has passkeys disabled", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        h.enabled.value = false;
        handler(sender(), unknown());
        h.enabled.value = true;
        h.enabled.siteDisabled = true;
        handler(sender(), unknown());
        await flush();
        expect(h.sent).toHaveLength(0);
    });

    it("sends nothing from a sender that is not the top frame, not this extension, or not an http(s) page", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        handler({ ...sender(), frameId: 2 }, unknown());
        handler({ ...sender(), id: "other" }, unknown());
        handler({ ...sender("ftp://example.com/x"), url: "ftp://example.com/x" }, unknown());
        handler(undefined, unknown());
        await flush();
        expect(h.sent).toHaveLength(0);
    });

    it("applies the RP ID rules to the origin: the RP ID must be the origin's host or a parent of it, not a public suffix", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        handler(sender(), unknown("other.org"));
        handler(sender(), unknown("com"));
        handler(sender(), unknown(""));
        handler(sender("https://example.co.uk/x"), unknown("co.uk"));
        await flush();
        expect(h.sent).toHaveLength(0);
        handler(sender(), unknown("login.example.com"));
        handler(sender(), unknown("example.com"));
        await flush();
        expect(h.sent.filter(s => s.session === "websocket").map(s => (s.params[0] as any).rpId)).toEqual(["login.example.com", "example.com"]);
    });

    it("logs a refusal from a session with the code only, never a credential id", async () => {
        const h = harness();
        h.env.rpcSend = async () => [{ resultWrapper: { error: { message: "PASSKEY_NOT_FOUND: no such passkey" } } }];
        createSignalHandler(h.env)(sender(), unknown());
        await flush();
        expect(h.logs).toEqual([
            { level: "debug", message: "passkey signal not accepted: PASSKEY_NOT_FOUND" },
            { level: "debug", message: "passkey signal not accepted: PASSKEY_NOT_FOUND" }
        ]);
        expect(h.logs.some(l => l.message.includes(CREDENTIAL))).toBe(false);
    });

    it("never throws, even when the random source fails", () => {
        const h = harness();
        h.env.random = () => {
            throw new Error("no randomness");
        };
        expect(() => createSignalHandler(h.env)(sender(), unknown())).not.toThrow();
        expect(h.logs).toEqual([{ level: "debug", message: "passkey signal dropped" }]);
    });
});

describe("signal rate limit (F6)", () => {
    it("allows 10 signals per origin and RP ID in a minute, then drops the rest until the window passes", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        for (let i = 0; i < SIGNALS_PER_RP_MAX + 3; i++) handler(sender(), unknown());
        await flush();
        expect(h.sent.filter(s => s.session === "websocket")).toHaveLength(SIGNALS_PER_RP_MAX);
        h.clock.now += SIGNALS_PER_RP_WINDOW_MS;
        handler(sender(), unknown());
        await flush();
        expect(h.sent.filter(s => s.session === "websocket")).toHaveLength(SIGNALS_PER_RP_MAX + 1);
    });

    it("counts each (origin, RP ID) pair separately", async () => {
        const h = harness();
        const handler = createSignalHandler(h.env);
        for (let i = 0; i < SIGNALS_PER_RP_MAX; i++) handler(sender(), unknown());
        handler(sender(), unknown("login.example.com"));
        handler(sender("https://other.example.com/"), unknown("example.com"));
        await flush();
        expect(h.sent.filter(s => s.session === "websocket")).toHaveLength(SIGNALS_PER_RP_MAX + 2);
    });

    it("a limiter that refused a pair records nothing for it", () => {
        const limiter = new SignalLimiter();
        for (let i = 0; i < SIGNALS_PER_RP_MAX; i++) expect(limiter.allow("https://a.test", "a.test", 0)).toBe(true);
        expect(limiter.allow("https://a.test", "a.test", 1)).toBe(false);
        expect(limiter.allow("https://a.test", "a.test", SIGNALS_PER_RP_WINDOW_MS)).toBe(true);
    });
});

describe("signalPasskeysRpc (F6)", () => {
    const req = { requestId: "AAAAAAAAAAAAAAAAAAAAAA", rpId: "example.com", origin: "https://example.com", kind: "unknownCredential" as const, credentialId: CREDENTIAL };

    it("calls SignalPasskeys on the session with the request", async () => {
        const calls: unknown[] = [];
        const send = async (_s: any, method: string, params: unknown[]) => {
            calls.push([method, params]);
            return [{ resultWrapper: { result: {} } }];
        };
        expect(await signalPasskeysRpc(send, { features: () => [] }, req)).toEqual({ ok: true, value: undefined });
        expect(calls).toEqual([["SignalPasskeys", [req]]]);
    });

    it("a reply that is not an object is PASSKEY_INTERNAL, and an error reply gives its code", async () => {
        const notObject = async () => [{ resultWrapper: { result: [] } }];
        expect(await signalPasskeysRpc(notObject, { features: () => [] }, req)).toEqual({ ok: false, code: "PASSKEY_INTERNAL" });
        const failing = async () => [{ resultWrapper: { error: { message: "PASSKEY_INVALID_ARGUMENT: bad" } } }];
        expect(await signalPasskeysRpc(failing, { features: () => [] }, req)).toEqual({ ok: false, code: "PASSKEY_INVALID_ARGUMENT" });
    });
});
