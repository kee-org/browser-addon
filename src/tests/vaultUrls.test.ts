import { describe, expect, it } from "vitest";
import { getManifest } from "../manifest";
import { KEE_VAULT_URL_PATTERNS, KEE_VAULT_URL_PREFIXES } from "../common/vaultUrls";
import { PASSKEY_EXCLUDE_MATCHES } from "../background/passkeys/registerContentScripts";

// The expected lists: the legacy Kee Vault 1 hosts plus the Kee Vault 2 hosts. They must stay identical
// for the manifest content scripts and for what background code compares against.
const LEGACY_GLOBS = ["https://app-dev.kee.pm/*", "https://app-dev.kee.pm:8087/*", "https://app-beta.kee.pm/*", "https://app2-beta.kee.pm/*", "https://app.kee.pm/*", "https://keevault.pm/*"];
const LEGACY_PREFIXES = ["https://app-dev.kee.pm/", "https://app-dev.kee.pm:8087/", "https://app-beta.kee.pm/", "https://app2-beta.kee.pm/", "https://app.kee.pm/", "https://keevault.pm/"];

describe("shared Kee Vault URL list", () => {
    it("the shared patterns equal the legacy glob list", () => {
        expect([...KEE_VAULT_URL_PATTERNS]).toEqual(LEGACY_GLOBS);
    });

    it("the shared prefixes equal the legacy startsWith list used by main.ts", () => {
        expect([...KEE_VAULT_URL_PREFIXES]).toEqual(LEGACY_PREFIXES);
    });

    it("the passkey exclusions equal the legacy list", () => {
        expect([...PASSKEY_EXCLUDE_MATCHES]).toEqual(LEGACY_GLOBS);
    });

    it("the generated manifest keeps the same content script lists", async () => {
        const manifest = await getManifest();
        const [page, vault] = manifest.content_scripts ?? [];
        // Tests run as a development build, which also trusts a local Kee Vault 2
        const expected = [...LEGACY_GLOBS, "http://localhost:*/*"];
        expect(page.exclude_globs).toEqual(expected);
        expect(vault.include_globs).toEqual(expected);
        expect(manifest.web_accessible_resources?.[0].matches).toContain("http://localhost/*");
        expect(page.js).toEqual(["./dist/page/index.global.js"]);
        expect(vault.js).toEqual(["./dist/vault/index.global.js"]);
    });
});
