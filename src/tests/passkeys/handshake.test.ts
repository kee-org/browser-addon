import { describe, expect, it, vi } from "vitest";
import { base64urlEncode } from "../../passkeys/base64url";
import { HS_TAG } from "../../passkeys/constants";
import { installHandshake, type HandshakeEvent } from "../../passkeys/bridge/handshake";
import { bytes } from "./harness/mainRealm";

// WP5 handshake tests (PASSKEYS_PLAN 7.2, 16.1 handshake.test.ts). Fakes stand in for window and events.
const SELF = { self: true };
const ORIGIN = "https://example.com";
const TOK = base64urlEncode(bytes(...Array.from({ length: 16 }, (_, i) => i)));

function setup() {
    let listener: ((e: HandshakeEvent) => void) | null = null;
    let capture = false;
    const win = {
        addEventListener: vi.fn((_type: string, fn: (e: HandshakeEvent) => void, cap: boolean) => {
            listener = fn;
            capture = cap;
        })
    };
    const accepted: { port: unknown; tok: string }[] = [];
    installHandshake(win, SELF, ORIGIN, (port, tok) => accepted.push({ port, tok }));
    const fire = (overrides: Partial<HandshakeEvent> & { data?: unknown } = {}) => {
        const stops = { count: 0 };
        const event: HandshakeEvent = {
            source: SELF,
            origin: ORIGIN,
            data: { $: HS_TAG, v: 1, tok: TOK },
            ports: [{ port: "p" }],
            stopImmediatePropagation: () => {
                stops.count++;
            },
            ...overrides
        };
        listener!(event);
        return stops.count;
    };
    return { fire, accepted, win, getCapture: () => capture };
}

describe("bridge handshake (7.2)", () => {
    it("registers a capture-phase listener synchronously", () => {
        const { win, getCapture } = setup();
        expect(win.addEventListener).toHaveBeenCalledTimes(1);
        expect(getCapture()).toBe(true);
    });

    it("accepts a valid handshake and stops its propagation", () => {
        const { fire, accepted } = setup();
        expect(fire()).toBe(1);
        expect(accepted).toHaveLength(1);
        expect(accepted[0].tok).toBe(TOK);
    });

    it("the first valid handshake wins; later ones are stopped and ignored", () => {
        const { fire, accepted } = setup();
        fire();
        expect(fire({ ports: [{ port: "second" }] })).toBe(1);
        expect(accepted).toHaveLength(1);
    });

    it("rejects a wrong source, origin, port count, extra key or tag", () => {
        for (const overrides of [
            { source: {} },
            { origin: "https://evil.example" },
            { ports: [] },
            { ports: [1, 2] },
            { data: { $: HS_TAG, v: 1, tok: TOK, extra: true } },
            { data: { $: HS_TAG, v: 2, tok: TOK } },
            { data: { $: HS_TAG, v: 1, tok: "short" } },
            { data: { $: HS_TAG, v: 1, tok: TOK.replace(/A/g, "+") } }
        ]) {
            const { fire, accepted } = setup();
            expect(fire(overrides as Partial<HandshakeEvent>), JSON.stringify(overrides)).toBe(1);
            expect(accepted, JSON.stringify(overrides)).toHaveLength(0);
        }
    });

    it("messages without the tag are not stopped and not accepted", () => {
        const { fire, accepted } = setup();
        expect(fire({ data: { hello: 1 } })).toBe(0);
        expect(fire({ data: "text" })).toBe(0);
        expect(accepted).toHaveLength(0);
    });

    it("a tagged value with a prototype other than Object.prototype is stopped but refused", () => {
        const { fire, accepted } = setup();
        const data = Object.create({ inherited: true });
        Object.assign(data, { $: HS_TAG, v: 1, tok: TOK });
        expect(fire({ data })).toBe(1);
        expect(accepted).toHaveLength(0);
    });
});
