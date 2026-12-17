/* eslint-disable camelcase */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addUpdateEntry, buildUpdateEntry, classifyVersion, createJwt, hashBuffer, parseHash, verifyHash, versionUrl } from "../../scripts/amo";

const GUID = "keefox@chris.tomlinson";

describe("createJwt", () => {
    const token = createJwt("user:1:2", "s3cret", 1700000000, "abc123");
    const [header, payload, signature] = token.split(".");

    it("has an HS256 header and the claims AMO requires", () => {
        expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
        expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({ iss: "user:1:2", jti: "abc123", iat: 1700000000, exp: 1700000060 });
    });

    it("is signed with the API secret", () => {
        expect(signature).toBe(createHmac("sha256", "s3cret").update(`${header}.${payload}`).digest("base64url"));
        expect(signature).not.toBe(createHmac("sha256", "other").update(`${header}.${payload}`).digest("base64url"));
    });

    it("uses a fresh jti and base64url only characters by default", () => {
        const a = createJwt("k", "s");
        const b = createJwt("k", "s");
        expect(a).not.toBe(b);
        expect(a).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    });
});

describe("versionUrl", () => {
    it("uses the v prefix and encodes the guid", () => {
        expect(versionUrl("https://addons.mozilla.org/api/v5/", GUID, "4.2.7")).toBe("https://addons.mozilla.org/api/v5/addons/addon/keefox%40chris.tomlinson/versions/v4.2.7/");
    });
    it("tolerates a base URL without a trailing slash", () => {
        expect(versionUrl("http://localhost:1234/api/v5", GUID, "1.0.0")).toBe("http://localhost:1234/api/v5/addons/addon/keefox%40chris.tomlinson/versions/v1.0.0/");
    });
});

describe("classifyVersion", () => {
    const file = (status: string) => ({ file: { status, url: "https://addons.mozilla.org/api/v5/downloads/file/1/a.xpi", hash: "sha256:abcd" } });

    it("404 means not submitted", () => {
        expect(classifyVersion(404, undefined)).toEqual({ state: "missing" });
    });
    it("a public file is signed and carries url and hash", () => {
        expect(classifyVersion(200, file("public"))).toEqual({ state: "signed", fileUrl: "https://addons.mozilla.org/api/v5/downloads/file/1/a.xpi", fileHash: "sha256:abcd" });
    });
    it("an unreviewed file or no file yet is pending", () => {
        expect(classifyVersion(200, file("unreviewed")).state).toBe("pending");
        expect(classifyVersion(200, { file: null }).state).toBe("pending");
        expect(classifyVersion(200, {}).state).toBe("pending");
    });
    it("a disabled file or version is rejected", () => {
        expect(classifyVersion(200, file("disabled")).state).toBe("rejected");
        expect(classifyVersion(200, { is_disabled: true, ...file("public") }).state).toBe("rejected");
    });
    it("throws on other HTTP statuses and on public files without a hash", () => {
        expect(() => classifyVersion(401, {})).toThrow();
        expect(() => classifyVersion(200, { file: { status: "public" } })).toThrow();
    });
});

describe("hashes", () => {
    const data = Buffer.from("hello");
    const hex = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    it("hashBuffer computes sha256 by default", () => {
        expect(hashBuffer(data)).toBe(hex);
    });
    it("parseHash accepts prefixed and bare hashes", () => {
        expect(parseHash(`sha256:${hex.toUpperCase()}`)).toEqual({ algorithm: "sha256", hex });
        expect(parseHash(hex)).toEqual({ algorithm: "sha256", hex });
        expect(() => parseHash("nonsense!")).toThrow();
    });
    it("verifyHash accepts matching and rejects mismatching data", () => {
        expect(() => verifyHash(data, `sha256:${hex}`)).not.toThrow();
        expect(() => verifyHash(Buffer.from("tampered"), `sha256:${hex}`)).toThrow(/does not match/);
    });
});

describe("update manifest", () => {
    const xpi = Buffer.from("fake xpi");
    const link = "https://github.com/kee-org/browser-addon/releases/download/4.2.7/kee-4.2.7-beta-signed.xpi";
    const entry = buildUpdateEntry("4.2.7", link, xpi, "153.0");

    // Mirrors the hand-formatted real file: the last entry has an inline gecko object and there is no trailing newline.
    const manifest = `{
    "addons": {
        "${GUID}": {
            "updates": [
                {
                    "version": "3.11.10",
                    "update_link": "https://example.test/a.xpi",
                    "update_hash": "sha256:28c4"
                },
                {
                    "version": "4.0.5",
                    "update_link": "https://example.test/b.xpi",
                    "update_hash": "sha256:62df",
                    "applications": {
                        "gecko": { "strict_min_version": "126.0" }
                    }
                }
            ]
        }
    }
}`;

    it("builds an entry with a sha256 hash and the minimum version", () => {
        expect(entry).toEqual({ version: "4.2.7", update_link: link, update_hash: `sha256:${hashBuffer(xpi)}`, applications: { gecko: { strict_min_version: "153.0" } } });
        expect(buildUpdateEntry("1.0.0", link, xpi).applications).toBeUndefined();
    });

    it("appends the entry and leaves the rest of the file byte for byte unchanged", () => {
        const { text, changed } = addUpdateEntry(manifest, GUID, entry);
        expect(changed).toBe(true);
        // Removing the new block (and the comma that now follows the old last entry) restores the original text.
        expect(text.replace(/,\n {16}\{\n {20}"version": "4\.2\.7"[\s\S]*?\n {16}\}(?=\n {12}\])/, "")).toBe(manifest);
        const parsed = JSON.parse(text);
        expect(parsed.addons[GUID].updates).toHaveLength(3);
        expect(parsed.addons[GUID].updates[2]).toEqual(entry);
        expect(text).toContain(`                {\n                    "version": "4.2.7",\n                    "update_link": "${link}",`);
        expect(text).toContain("\"gecko\": { \"strict_min_version\": \"153.0\" }");
        expect(text.endsWith("            ]\n        }\n    }\n}")).toBe(true);
    });

    it("is a no-op when the version is already listed", () => {
        const first = addUpdateEntry(manifest, GUID, entry);
        const second = addUpdateEntry(first.text, GUID, { ...entry, update_hash: "sha256:different" });
        expect(second.changed).toBe(false);
        expect(second.text).toBe(first.text);
    });

    it("keeps a trailing newline if the file had one", () => {
        const { text } = addUpdateEntry(`${manifest}\n`, GUID, entry);
        expect(text.endsWith("}\n")).toBe(true);
        expect(JSON.parse(text).addons[GUID].updates).toHaveLength(3);
    });

    it("falls back to re-serialising with 4-space indent for unexpected layouts", () => {
        const compact = JSON.stringify({ addons: { [GUID]: { updates: [] } }, other: 1 });
        const { text, changed } = addUpdateEntry(compact, GUID, entry);
        expect(changed).toBe(true);
        expect(text).toBe(JSON.stringify({ addons: { [GUID]: { updates: [entry] } }, other: 1 }, null, 4));
    });

    it("handles an entry without applications", () => {
        const { text } = addUpdateEntry(manifest, GUID, buildUpdateEntry("4.2.8", link, xpi));
        expect(JSON.parse(text).addons[GUID].updates[2].applications).toBeUndefined();
    });

    it("rejects a manifest that does not know the add-on", () => {
        expect(() => addUpdateEntry(manifest, "other@id", entry)).toThrow(/no updates list/);
    });
});
