import { describe, expect, it } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { extractCreate, extractGet } from "../../passkeys/main/extractOptions";
import { bytes, builtinRealm, filled, intrinsicsFor } from "./harness/mainRealm";

// WP5 extraction tests (PASSKEYS_PLAN 12.2, 16.1 extractOptions.test.ts). Hostile inputs must either fall
// through (null) or produce exactly the plain data expected. Nothing may throw out of the extractor.
const I = intrinsicsFor(builtinRealm());
const create = (publicKey: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    publicKey: {
        rp: { id: "example.com", name: "Example" },
        user: { id: bytes(1, 2, 3), name: "alice", displayName: "Alice" },
        challenge: bytes(9, 9, 9, 9),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        ...publicKey
    },
    ...extra
});
const get = (publicKey: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    publicKey: { challenge: bytes(4, 5, 6), ...publicKey },
    ...extra
});

describe("extractCreate", () => {
    it("F4: mediation conditional is kept; absent and other values read as null (a modal create is unchanged)", () => {
        expect(extractCreate(I, create({}, { mediation: "conditional" }))?.options.mediation).toBe("conditional");
        expect(extractCreate(I, create())?.options.mediation).toBeNull();
        expect(extractCreate(I, create({}, { mediation: "silent" }))?.options.mediation).toBeNull();
    });

    it("copies a typical request into the plain shape", () => {
        const result = extractCreate(I, create({ timeout: 60000, attestation: "none", authenticatorSelection: { residentKey: "required", authenticatorAttachment: "platform" }, extensions: { credProps: true } }));
        expect(result).not.toBeNull();
        expect(result!.options).toEqual({
            rpIdRequested: "example.com",
            rpName: "Example",
            userId: base64urlEncode(bytes(1, 2, 3)),
            userName: "alice",
            userDisplayName: "Alice",
            challenge: base64urlEncode(bytes(9, 9, 9, 9)),
            algs: [-7],
            timeoutMs: 60000,
            excludeIds: [],
            attestation: "none",
            attachment: "platform",
            residentKey: "required",
            requireResidentKey: null,
            userVerification: null,
            credProps: true,
            unsupportedExtensions: false,
            hasSignal: false,
            mediation: null
        });
        expect(result!.signal).toBeNull();
    });

    it("returns null for non-object options, a missing publicKey and a non-object publicKey", () => {
        expect(extractCreate(I, undefined)).toBeNull();
        expect(extractCreate(I, null)).toBeNull();
        expect(extractCreate(I, "publicKey")).toBeNull();
        expect(extractCreate(I, {})).toBeNull();
        expect(extractCreate(I, { publicKey: 3 })).toBeNull();
    });

    it("F-hostile: each property is read at most once, even when the getter changes its value", () => {
        let reads = 0;
        const options = {
            get publicKey() {
                reads++;
                return { rp: { id: `n${reads}.example`, name: "x" }, user: { id: bytes(1), name: "a", displayName: "a" }, challenge: bytes(1), pubKeyCredParams: [{ alg: -7 }] };
            }
        };
        const result = extractCreate(I, options);
        expect(reads).toBe(1);
        expect(result!.options.rpIdRequested).toBe("n1.example");
    });

    it("a throwing getter falls through instead of throwing", () => {
        const options = {
            get publicKey() {
                throw new Error("page getter");
            }
        };
        expect(() => extractCreate(I, options)).not.toThrow();
        expect(extractCreate(I, options)).toBeNull();
    });

    it("a Proxy over the options never throws and yields null or the plain data", () => {
        const proxy = new Proxy(create(), {
            get(target, key) {
                if (key === "publicKey") return (target as any).publicKey;
                throw new Error("trap");
            }
        });
        expect(() => extractCreate(I, proxy)).not.toThrow();
        expect(extractCreate(I, proxy)).toBeNull();
    });

    it("refuses fake ArrayBuffers (objects that only look like buffers)", () => {
        expect(extractCreate(I, create({ challenge: { byteLength: 4 } }))).toBeNull();
        expect(extractCreate(I, create({ challenge: { byteLength: 4, slice: () => new Uint8Array(4) } }))).toBeNull();
    });

    it("refuses a Proxy wrapped around a real buffer", () => {
        const proxy = new Proxy(new ArrayBuffer(4), {});
        expect(extractCreate(I, create({ challenge: proxy }))).toBeNull();
    });

    it("refuses detached buffers (empty challenge)", () => {
        const buffer = new ArrayBuffer(8);
        (buffer as any).transfer();
        expect(extractCreate(I, create({ challenge: buffer }))).toBeNull();
    });

    it("refuses SharedArrayBuffer-backed views", () => {
        const shared = new SharedArrayBuffer(8);
        expect(extractCreate(I, create({ challenge: new Uint8Array(shared) }))).toBeNull();
        expect(extractCreate(I, create({ challenge: shared }))).toBeNull();
    });

    it("copies the visible window of a typed array and of a DataView", () => {
        const backing = new Uint8Array([0, 1, 2, 3, 4, 5]);
        const view = new Uint8Array(backing.buffer, 2, 3);
        expect(extractCreate(I, create({ challenge: view }))!.options.challenge).toBe(base64urlEncode(bytes(2, 3, 4)));
        const dv = new DataView(backing.buffer, 1, 2);
        expect(extractCreate(I, create({ challenge: dv }))!.options.challenge).toBe(base64urlEncode(bytes(1, 2)));
    });

    it("refuses oversize challenges, empty challenges and oversize user ids", () => {
        expect(extractCreate(I, create({ challenge: filled(1025) }))).toBeNull();
        expect(extractCreate(I, create({ challenge: new Uint8Array(0) }))).toBeNull();
        expect(extractCreate(I, create({ user: { id: filled(65), name: "a", displayName: "a" } }))).toBeNull();
        expect(extractCreate(I, create({ user: { id: new Uint8Array(0), name: "a", displayName: "a" } }))).toBeNull();
    });

    it("falls through on sparse, oversized and non-object list elements", () => {
        const sparse = new Array(3);
        sparse[0] = { type: "public-key", alg: -7 };
        expect(extractCreate(I, create({ pubKeyCredParams: sparse }))).toBeNull();
        expect(extractCreate(I, create({ pubKeyCredParams: new Array(10000).fill({ alg: -7 }) }))).toBeNull();
        expect(extractCreate(I, create({ excludeCredentials: [5] }))).toBeNull();
        expect(extractCreate(I, create({ excludeCredentials: new Array(65).fill({ id: bytes(1) }) }))).toBeNull();
    });

    it("12.2: a list over the cap falls through and is never truncated to the cap", () => {
        // 64 entries are the cap and are copied in full; 65 must not be cut down to the first 64.
        const atCap = extractCreate(I, create({ excludeCredentials: new Array(64).fill({ id: filled(16) }) }));
        expect(atCap?.options.excludeIds).toHaveLength(64);
        expect(extractCreate(I, create({ excludeCredentials: new Array(65).fill({ id: filled(16) }) }))).toBeNull();
        // Algs cap is 16: a 17th entry falls through, the first 16 are not kept.
        const algs = Array.from({ length: 17 }, (_, i) => ({ type: "public-key", alg: -7 - i }));
        expect(extractCreate(I, create({ pubKeyCredParams: algs }))).toBeNull();
        expect(extractGet(I, get({ allowCredentials: new Array(65).fill({ id: filled(16) }) }))).toBeNull();
    });

    it("truncates display strings to 128 characters", () => {
        const long = "n".repeat(200);
        const result = extractCreate(I, create({ rp: { id: "example.com", name: long } }));
        expect(result!.options.rpName).toHaveLength(128);
    });

    it("refuses a non-string display name", () => {
        expect(extractCreate(I, create({ rp: { id: "example.com", name: 5 } }))).toBeNull();
    });

    it("records credProps only when it is exactly true", () => {
        expect(extractCreate(I, create({ extensions: { credProps: true } }))!.options.credProps).toBe(true);
        expect(extractCreate(I, create({ extensions: { credProps: "yes" } }))!.options.credProps).toBe(false);
        expect(extractCreate(I, create({ extensions: { credProps: false } }))!.options.credProps).toBe(false);
    });

    it("F-out-of-scope: a truthy functional extension sets unsupportedExtensions, a falsy one does not", () => {
        expect(extractCreate(I, create({ extensions: { prf: { eval: {} } } }))!.options.unsupportedExtensions).toBe(true);
        expect(extractCreate(I, create({ extensions: { largeBlob: { support: "preferred" } } }))!.options.unsupportedExtensions).toBe(true);
        expect(extractCreate(I, create({ extensions: { hmacCreateSecret: false } }))!.options.unsupportedExtensions).toBe(false);
    });

    it("falls through on password, federated, identity, otp and digital members", () => {
        for (const key of ["password", "federated", "identity", "otp", "digital"]) {
            expect(extractCreate(I, create({}, { [key]: {} })), key).toBeNull();
        }
    });

    it("an aborted signal falls through, a non-AbortSignal signal falls through, a live signal is returned", () => {
        const aborted = new AbortController();
        aborted.abort();
        expect(extractCreate(I, create({}, { signal: aborted.signal }))).toBeNull();
        expect(extractCreate(I, create({}, { signal: { aborted: false } }))).toBeNull();
        const live = new AbortController();
        const result = extractCreate(I, create({}, { signal: live.signal }));
        expect(result!.options.hasSignal).toBe(true);
        expect(result!.signal).toBe(live.signal);
    });

    it("reads each option once, including the signal", () => {
        const counts: Record<string, number> = {};
        const counted = (key: string, value: unknown) => ({
            get() {
                counts[key] = (counts[key] ?? 0) + 1;
                return value;
            },
            enumerable: true
        });
        const pk = create().publicKey;
        const options = Object.defineProperties({}, {
            publicKey: counted("publicKey", pk),
            signal: counted("signal", undefined)
        });
        extractCreate(I, options);
        expect(counts.publicKey).toBe(1);
        expect(counts.signal).toBe(1);
    });
});

describe("extractGet", () => {
    it("copies a typical request, including allowCredentials", () => {
        const result = extractGet(I, get({ rpId: "example.com", timeout: 1000, userVerification: "preferred", allowCredentials: [{ type: "public-key", id: bytes(1, 2) }] }, { mediation: "optional" }));
        expect(result!.options).toEqual({
            rpIdRequested: "example.com",
            challenge: base64urlEncode(bytes(4, 5, 6)),
            timeoutMs: 1000,
            allowIds: [base64urlEncode(bytes(1, 2))],
            userVerification: "preferred",
            mediation: "optional",
            unsupportedExtensions: false,
            hasSignal: false
        });
    });

    it("F3: parses mediation conditional; falls through on silent and on unknown mediation values", () => {
        expect(extractGet(I, get({}, { mediation: "conditional" }))?.options.mediation).toBe("conditional");
        expect(extractGet(I, get({}, { mediation: "silent" }))).toBeNull();
        expect(extractGet(I, get({}, { mediation: "sometimes" }))).toBeNull();
    });

    it("falls through on oversize allowCredentials and on oversize ids", () => {
        expect(extractGet(I, get({ allowCredentials: new Array(65).fill({ id: bytes(1) }) }))).toBeNull();
        expect(extractGet(I, get({ allowCredentials: [{ id: filled(1024) }] }))).toBeNull();
    });

    it("falls through on a missing challenge", () => {
        expect(extractGet(I, { publicKey: {} })).toBeNull();
    });
});
