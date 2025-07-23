import { describe, expect, it } from "vitest";
import { buildClientDataJSON } from "../../passkeys/clientData";

describe("buildClientDataJSON pinned bytes", () => {
    it("create, https origin", () => {
        expect(buildClientDataJSON("create", "AQID", "https://login.example.com")).toBe(
            '{"type":"webauthn.create","challenge":"AQID","origin":"https://login.example.com","crossOrigin":false}'
        );
    });

    it("get, https origin with a non-default port", () => {
        expect(buildClientDataJSON("get", "AQID", "https://example.com:8443")).toBe(
            '{"type":"webauthn.get","challenge":"AQID","origin":"https://example.com:8443","crossOrigin":false}'
        );
    });

    it("get, IPv6 localhost origin with a port", () => {
        expect(buildClientDataJSON("get", "AQID", "http://[::1]:3000")).toBe(
            '{"type":"webauthn.get","challenge":"AQID","origin":"http://[::1]:3000","crossOrigin":false}'
        );
    });

    it("uses the 1024-byte challenge maximum and a challenge with URL-unsafe-looking characters", () => {
        const challenge = Buffer.alloc(1024, 0xfb).toString("base64url");
        const text = buildClientDataJSON("create", challenge, "http://localhost:8080");
        expect(text).toBe(
            `{"type":"webauthn.create","challenge":"${challenge}","origin":"http://localhost:8080","crossOrigin":false}`
        );
    });

    it("contains no whitespace and always has crossOrigin false in this key order", () => {
        const text = buildClientDataJSON("get", "AQID", "https://a.example");
        expect(text).not.toMatch(/\s/);
        expect(Object.keys(JSON.parse(text))).toEqual(["type", "challenge", "origin", "crossOrigin"]);
        expect(JSON.parse(text).crossOrigin).toBe(false);
    });
});

describe("buildClientDataJSON refuses inputs outside the canonical grammar", () => {
    it("rejects an unknown operation", () => {
        expect(buildClientDataJSON("webauthn.get" as never, "AQID", "https://a.example")).toBeNull();
        expect(buildClientDataJSON("" as never, "AQID", "https://a.example")).toBeNull();
    });

    it("rejects challenges that are padded, not base64url, empty or over 1024 bytes", () => {
        expect(buildClientDataJSON("get", "AQID=", "https://a.example")).toBeNull();
        expect(buildClientDataJSON("get", "AQI+", "https://a.example")).toBeNull();
        expect(buildClientDataJSON("get", "", "https://a.example")).toBeNull();
        expect(buildClientDataJSON("get", "A".repeat(1369), "https://a.example")).toBeNull();
    });

    it("rejects origins that are not exactly their own serialised origin", () => {
        expect(buildClientDataJSON("get", "AQID", "https://a.example/")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://a.example/path")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://EXAMPLE.com")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://user@a.example")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://a.example?x=1")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://a.example#x")).toBeNull();
    });

    it("rejects origins that would need JSON escaping or are not http(s)", () => {
        expect(buildClientDataJSON("get", "AQID", 'https://a"b.example')).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://a\\b.example")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://a .example")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "chrome-extension://abcdef")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "null")).toBeNull();
    });

    it("rejects non-string inputs and very long origins without throwing", () => {
        expect(buildClientDataJSON("get", "AQID", null as never)).toBeNull();
        expect(buildClientDataJSON("get", undefined as never, "https://a.example")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", "https://" + "a".repeat(5000) + ".example")).toBeNull();
        expect(buildClientDataJSON("get", "AQID", { toString: () => "https://a.example" } as never)).toBeNull();
    });
});
