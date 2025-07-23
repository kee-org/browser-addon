import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkBackgroundBundle, checkMainBundle, E2E_MARKER, MAIN_MAX_BYTES } from "../../../scripts/checkPasskeyMainBundle";

// WP5 bundle guard (PASSKEYS_PLAN 13.5, F-26, F-10). The rules are tested on crafted text, and the real build
// output is checked when extension/ exists (it is produced by npm run build).
const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const mainPath = join(repo, "extension/dist/passkeys/main.global.js");
const backgroundPath = join(repo, "extension/dist/background/index.js");

describe("MAIN bundle guard rules", () => {
    it("accepts neutral code, including words that merely contain kee", () => {
        expect(checkMainBundle("(function(){ const keeper = 1; const keen = 2; })();")).toEqual([]);
    });

    it("rejects the word Kee, product names and extension APIs", () => {
        expect(checkMainBundle("var kee = 1;")).not.toEqual([]);
        expect(checkMainBundle("// Kee")).not.toEqual([]);
        expect(checkMainBundle("KeePass")).not.toEqual([]);
        expect(checkMainBundle("kprpc")).not.toEqual([]);
        expect(checkMainBundle("https://keevault.pm")).not.toEqual([]);
        expect(checkMainBundle("chrome.runtime.id")).not.toEqual([]);
        expect(checkMainBundle("browser.storage.local")).not.toEqual([]);
        expect(checkMainBundle("chrome-extension://x")).not.toEqual([]);
        expect(checkMainBundle("moz-extension://x")).not.toEqual([]);
        expect(checkMainBundle("//# sourceMappingURL=x.map")).not.toEqual([]);
        expect(checkMainBundle("Vue")).not.toEqual([]);
        expect(checkMainBundle("pinia")).not.toEqual([]);
    });

    it("rejects a bundle over 40 KB", () => {
        expect(checkMainBundle("a".repeat(MAIN_MAX_BYTES + 1))).not.toEqual([]);
        expect(checkMainBundle("a".repeat(MAIN_MAX_BYTES))).toEqual([]);
    });
});

describe("background bundle guard rules (F-10)", () => {
    it("fails when the e2e branch is present outside an e2e build", () => {
        expect(checkBackgroundBundle("x E2E_PASSKEY_EVENT_SESSION_ENABLED y", false)).not.toEqual([]);
        expect(checkBackgroundBundle("no marker here", false)).toEqual([]);
    });

    it("fails when an e2e build lacks the branch", () => {
        expect(checkBackgroundBundle("no marker here", true)).not.toEqual([]);
        expect(checkBackgroundBundle("x E2E_PASSKEY_EVENT_SESSION_ENABLED y", true)).toEqual([]);
    });
});

describe("build output", () => {
    it.skipIf(!existsSync(mainPath))("the built MAIN bundle passes the guard", () => {
        expect(checkMainBundle(readFileSync(mainPath, "utf8"))).toEqual([]);
    });

    // An e2e bundle legitimately contains the e2e branch. The build-time guard (check:passkeys) verifies each
    // build mode, so this unit check covers only the non-e2e background bundle.
    it.skipIf(!existsSync(backgroundPath))("the built non-e2e background bundle passes the guard", () => {
        const text = readFileSync(backgroundPath, "utf8");
        if (text.includes(E2E_MARKER)) return;
        expect(checkBackgroundBundle(text, false)).toEqual([]);
    });
});
