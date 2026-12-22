import { describe, expect, it } from "vitest";
import { parseCreateOptions, parseGetOptions, parseHints, readPlainArray, readPlainObject } from "../../passkeys/optionsSchema";

// A create bag exactly as the MAIN script will produce it (6.2).
const validCreate = () => ({
    rpIdRequested: "example.com",
    rpName: "Example",
    userId: "AQID",
    userName: "alice",
    userDisplayName: "Alice",
    challenge: "AQIDBA",
    algs: [-7, -257],
    timeoutMs: 60000,
    excludeIds: ["AQID"],
    attestation: "none",
    attachment: null,
    residentKey: "required",
    requireResidentKey: null,
    userVerification: "preferred",
    credProps: true,
    unsupportedExtensions: false,
    hasSignal: false,
    mediation: null
});

const validGet = () => ({
    rpIdRequested: null,
    challenge: "AQIDBA",
    timeoutMs: null,
    allowIds: ["AQID", "BAUG"],
    userVerification: null,
    mediation: "optional",
    unsupportedExtensions: false,
    hasSignal: true
});

const validHints = () => ({
    docOrigin: "https://example.com",
    secure: true,
    activation: null,
    focused: true,
    visible: true,
    isTop: true,
    prerendering: false
});

describe("parseCreateOptions: well-formed input", () => {
    it("returns the same plain data for a well-formed bag", () => {
        expect(parseCreateOptions(validCreate())).toEqual(validCreate());
    });

    it("accepts null-prototype objects with the same keys", () => {
        const bag = Object.assign(Object.create(null), validCreate());
        expect(parseCreateOptions(bag)).toEqual(validCreate());
    });

    it("accepts the maximum sizes exactly", () => {
        const bag = validCreate();
        bag.rpName = "x".repeat(128);
        bag.algs = Array.from({ length: 16 }, () => -7);
        bag.excludeIds = Array.from({ length: 64 }, () => "AQID");
        bag.challenge = "A".repeat(1366);
        bag.userId = "A".repeat(86);
        expect(parseCreateOptions(bag)).not.toBeNull();
    });

    it("keeps a credential id of 1023 bytes and rejects 1024", () => {
        const id1023 = "A".repeat(1364);
        const id1024 = "A".repeat(1368);
        const ok = { ...validCreate(), excludeIds: [id1023] };
        expect(parseCreateOptions(ok)).not.toBeNull();
        expect(parseCreateOptions({ ...validCreate(), excludeIds: [id1024] })).toBeNull();
    });
});

describe("parseCreateOptions: structural rejection", () => {
    it("rejects a missing key", () => {
        // mediation is the one optional create key (F4), tested below.
        for (const key of Object.keys(validCreate()).filter(k => k !== "mediation")) {
            const bag: Record<string, unknown> = validCreate();
            delete bag[key];
            expect(parseCreateOptions(bag), key).toBeNull();
        }
    });

    it("F4: an absent mediation reads as null; conditional is kept; other values are refused", () => {
        const bag: Record<string, unknown> = validCreate();
        delete bag.mediation;
        expect(parseCreateOptions(bag)?.mediation).toBeNull();
        expect(parseCreateOptions({ ...validCreate(), mediation: "conditional" })?.mediation).toBe("conditional");
        expect(parseCreateOptions({ ...validCreate(), mediation: 3 })).toBeNull();
    });

    it("rejects unknown keys, including prototype-pollution names", () => {
        expect(parseCreateOptions({ ...validCreate(), extra: 1 })).toBeNull();
        const own = validCreate();
        Object.defineProperty(own, "__proto__", { value: 1, enumerable: true, writable: true, configurable: true });
        expect(parseCreateOptions(own)).toBeNull();
        expect(parseCreateOptions({ ...validCreate(), constructor: 1 })).toBeNull();
        expect(parseCreateOptions({ ...validCreate(), toJSON: () => ({}) })).toBeNull();
    });

    it("rejects symbol keys", () => {
        expect(parseCreateOptions({ ...validCreate(), [Symbol("s")]: 1 })).toBeNull();
    });

    it("rejects non-enumerable own properties", () => {
        const bag = validCreate();
        Object.defineProperty(bag, "rpName", { value: "Example", enumerable: false });
        expect(parseCreateOptions(bag)).toBeNull();
    });

    it("rejects class instances and arrays in place of the bag", () => {
        class Bag {}
        expect(parseCreateOptions(Object.assign(new Bag(), validCreate()))).toBeNull();
        expect(parseCreateOptions([validCreate()])).toBeNull();
    });

    it("rejects an object whose prototype was replaced", () => {
        const bag = Object.assign(Object.create({ inherited: true }), validCreate());
        expect(parseCreateOptions(bag)).toBeNull();
    });

    it("rejects non-object values without throwing", () => {
        for (const value of [null, undefined, 1, "x", true, Symbol("s"), () => 1, 10n]) {
            expect(parseCreateOptions(value)).toBeNull();
        }
    });
});

describe("parseCreateOptions: wrong types and out-of-range values", () => {
    const mutate = (key: string, value: unknown) => ({ ...validCreate(), [key]: value });

    it("rejects wrong primitive types", () => {
        expect(parseCreateOptions(mutate("rpName", 42))).toBeNull();
        expect(parseCreateOptions(mutate("credProps", "true"))).toBeNull();
        expect(parseCreateOptions(mutate("hasSignal", 1))).toBeNull();
        expect(parseCreateOptions(mutate("timeoutMs", "60000"))).toBeNull();
        expect(parseCreateOptions(mutate("attestation", undefined))).toBeNull();
    });

    it("rejects non-finite and fractional timeouts", () => {
        expect(parseCreateOptions(mutate("timeoutMs", Infinity))).toBeNull();
        expect(parseCreateOptions(mutate("timeoutMs", NaN))).toBeNull();
        expect(parseCreateOptions(mutate("timeoutMs", 1.5))).toBeNull();
        expect(parseCreateOptions(mutate("timeoutMs", -1))).toBeNull();
    });

    it("rejects display strings longer than 128 UTF-16 units", () => {
        expect(parseCreateOptions(mutate("userName", "x".repeat(129)))).toBeNull();
        expect(parseCreateOptions(mutate("rpName", "\u{1F600}".repeat(65)))).toBeNull();
    });

    it("counts non-BMP characters as two units and accepts 64 of them", () => {
        expect(parseCreateOptions(mutate("rpName", "\u{1F600}".repeat(64)))).not.toBeNull();
    });

    it("keeps lone surrogates as they are (sanitising is the dialog's job)", () => {
        const lone = "a\uD800b";
        expect(parseCreateOptions(mutate("userName", lone))).toEqual({ ...validCreate(), userName: lone });
    });

    it("rejects invalid base64url in userId, challenge and excludeIds", () => {
        expect(parseCreateOptions(mutate("userId", "AQI="))).toBeNull();
        expect(parseCreateOptions(mutate("userId", ""))).toBeNull();
        expect(parseCreateOptions(mutate("userId", "A".repeat(90)))).toBeNull();
        expect(parseCreateOptions(mutate("challenge", "AQI+"))).toBeNull();
        expect(parseCreateOptions(mutate("challenge", ""))).toBeNull();
        expect(parseCreateOptions(mutate("challenge", "A".repeat(1370)))).toBeNull();
        expect(parseCreateOptions(mutate("excludeIds", ["AQI/"]))).toBeNull();
    });

    it("rejects more than 64 excludeIds and more than 16 algs", () => {
        expect(parseCreateOptions(mutate("excludeIds", Array.from({ length: 65 }, () => "AQID")))).toBeNull();
        expect(parseCreateOptions(mutate("algs", Array.from({ length: 17 }, () => -7)))).toBeNull();
    });

    it("rejects non-integer or non-finite algs", () => {
        expect(parseCreateOptions(mutate("algs", [-7.5]))).toBeNull();
        expect(parseCreateOptions(mutate("algs", ["-7"]))).toBeNull();
        expect(parseCreateOptions(mutate("algs", [NaN]))).toBeNull();
    });

    it("rejects an rpIdRequested over the schema bound but accepts a long valid-length one", () => {
        expect(parseCreateOptions(mutate("rpIdRequested", "a".repeat(513)))).toBeNull();
        expect(parseCreateOptions(mutate("rpIdRequested", "a".repeat(300)))).not.toBeNull();
    });
});

describe("parseCreateOptions: hostile objects", () => {
    it("rejects a Proxy whose descriptor trap throws", () => {
        const proxy = new Proxy(validCreate(), {
            getOwnPropertyDescriptor() {
                throw new Error("trap");
            }
        });
        expect(parseCreateOptions(proxy)).toBeNull();
    });

    it("rejects a Proxy that reports keys it does not have", () => {
        const proxy = new Proxy(validCreate(), {
            ownKeys: () => [...Reflect.ownKeys(validCreate()), "extra"]
        });
        expect(parseCreateOptions(proxy)).toBeNull();
    });

    it("reads each property at most once through the descriptor trap and never through get", () => {
        const counts = new Map<PropertyKey, number>();
        let gets = 0;
        const proxy = new Proxy(validCreate(), {
            get(target, key) {
                gets++;
                return Reflect.get(target, key);
            },
            getOwnPropertyDescriptor(target, key) {
                counts.set(key, (counts.get(key) ?? 0) + 1);
                return Reflect.getOwnPropertyDescriptor(target, key);
            }
        });
        expect(parseCreateOptions(proxy)).toEqual(validCreate());
        expect(gets).toBe(0);
        for (const [, n] of counts) expect(n).toBeLessThanOrEqual(1);
    });

    it("rejects getters and reads them at most zero times", () => {
        let reads = 0;
        const bag = validCreate();
        Object.defineProperty(bag, "rpName", {
            enumerable: true,
            get() {
                reads++;
                return "Example";
            }
        });
        expect(parseCreateOptions(bag)).toBeNull();
        expect(reads).toBe(0);
    });

    it("rejects a getter that throws, and one that changes value between reads", () => {
        const throwing = validCreate();
        Object.defineProperty(throwing, "userName", { enumerable: true, get: () => { throw new Error("x"); } });
        expect(parseCreateOptions(throwing)).toBeNull();

        let n = 0;
        const changing = validCreate();
        Object.defineProperty(changing, "userName", { enumerable: true, get: () => (n++ ? "b" : "a") });
        expect(parseCreateOptions(changing)).toBeNull();
    });

    it("rejects an accessor on __proto__ used as an own key", () => {
        const bag = validCreate();
        Object.defineProperty(bag, "__proto__", { enumerable: true, get: () => ({}) });
        expect(parseCreateOptions(bag)).toBeNull();
    });

    it("rejects cyclic structures without recursing", () => {
        const bag: Record<string, unknown> = validCreate();
        bag.self = bag;
        expect(parseCreateOptions(bag)).toBeNull();
        const list: unknown[] = [-7];
        list.push(list);
        expect(parseCreateOptions({ ...validCreate(), algs: list })).toBeNull();
    });

    it("rejects a 10 000-element array before reading it", () => {
        const algs = new Array(10000).fill(-7);
        expect(parseCreateOptions({ ...validCreate(), algs })).toBeNull();
    });

    it("rejects sparse arrays and arrays with extra own properties", () => {
        const sparse = new Array(2);
        sparse[0] = -7;
        expect(parseCreateOptions({ ...validCreate(), algs: sparse })).toBeNull();
        const extra: unknown[] = [-7];
        Object.defineProperty(extra, "x", { value: 1, enumerable: true });
        expect(parseCreateOptions({ ...validCreate(), algs: extra })).toBeNull();
    });

    it("rejects arrays whose prototype is not Array.prototype", () => {
        const algs = [-7];
        Object.setPrototypeOf(algs, { length: 1 });
        expect(parseCreateOptions({ ...validCreate(), algs })).toBeNull();
    });

    it("treats a Proxy around an array as null or as identical plain data (never anything else)", () => {
        const proxy = new Proxy([-7], {});
        const result = parseCreateOptions({ ...validCreate(), algs: proxy });
        expect(result === null || (result.algs.length === 1 && result.algs[0] === -7)).toBe(true);
    });

    it("rejects a 10 MB string without comparing it", () => {
        const huge = "A".repeat(10 * 1024 * 1024);
        expect(parseCreateOptions({ ...validCreate(), challenge: huge })).toBeNull();
        expect(parseCreateOptions({ ...validCreate(), rpName: huge })).toBeNull();
    });

    it("rejects fake ArrayBuffer-like objects in place of strings", () => {
        expect(parseCreateOptions({ ...validCreate(), challenge: { byteLength: 4 } })).toBeNull();
        expect(parseCreateOptions({ ...validCreate(), challenge: new ArrayBuffer(4) })).toBeNull();
    });

    it("rejects toString and valueOf imposters where a string is expected", () => {
        const imposter = { toString: () => "AQID", valueOf: () => "AQID" };
        expect(parseCreateOptions({ ...validCreate(), userId: imposter })).toBeNull();
    });
});

describe("parseGetOptions", () => {
    it("returns the same plain data for a well-formed bag", () => {
        expect(parseGetOptions(validGet())).toEqual(validGet());
    });

    it("rejects a create bag, an extra key and wrong types", () => {
        expect(parseGetOptions(validCreate())).toBeNull();
        expect(parseGetOptions({ ...validGet(), extra: 1 })).toBeNull();
        expect(parseGetOptions({ ...validGet(), allowIds: "AQID" })).toBeNull();
        expect(parseGetOptions({ ...validGet(), mediation: 3 })).toBeNull();
        expect(parseGetOptions({ ...validGet(), hasSignal: "yes" })).toBeNull();
    });

    it("rejects more than 64 allowIds", () => {
        expect(parseGetOptions({ ...validGet(), allowIds: Array.from({ length: 65 }, () => "AQID") })).toBeNull();
    });

    it("rejects hostile objects", () => {
        const proxy = new Proxy(validGet(), { getOwnPropertyDescriptor: () => { throw new Error("x"); } });
        expect(parseGetOptions(proxy)).toBeNull();
    });
});

describe("parseHints", () => {
    it("returns the hints for a well-formed bag", () => {
        expect(parseHints(validHints())).toEqual(validHints());
    });

    it("rejects missing or extra hints and wrong types", () => {
        const bag: Record<string, unknown> = validHints();
        delete bag.isTop;
        expect(parseHints(bag)).toBeNull();
        expect(parseHints({ ...validHints(), isTop: "true" })).toBeNull();
        expect(parseHints({ ...validHints(), activation: 0 })).toBeNull();
        expect(parseHints({ ...validHints(), docOrigin: "x".repeat(2049) })).toBeNull();
        const own = validHints();
        Object.defineProperty(own, "__proto__", { value: 1, enumerable: true, writable: true, configurable: true });
        expect(parseHints(own)).toBeNull();
    });

    it("accepts activation as true, false or null", () => {
        for (const activation of [true, false, null]) {
            expect(parseHints({ ...validHints(), activation })).not.toBeNull();
        }
    });
});

describe("readPlainObject and readPlainArray", () => {
    it("readPlainObject returns null for every non-plain shape", () => {
        expect(readPlainObject(null, ["a"])).toBeNull();
        expect(readPlainObject([], ["a"])).toBeNull();
        expect(readPlainObject(new Map(), [])).toBeNull();
        expect(readPlainObject({ a: 1 }, ["a"])).toEqual({ a: 1 });
    });

    it("readPlainArray enforces the maximum and rejects holes", () => {
        expect(readPlainArray([1, 2], 2)).toEqual([1, 2]);
        expect(readPlainArray([1, 2, 3], 2)).toBeNull();
        expect(readPlainArray([1, , 3], 3)).toBeNull(); // eslint-disable-line no-sparse-arrays
        expect(readPlainArray("abc", 3)).toBeNull();
    });
});
