import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkMainBundle, MAIN_MAX_BYTES } from "../../../scripts/checkPasskeyMainBundle";

// WP5 bundle guard (PASSKEYS_PLAN 13.5, F-26). The rules are tested on crafted text, and the real MAIN build
// output is checked when extension/ exists (it is produced by npm run build).
const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const mainPath = join(repo, "extension/dist/passkeys/main.global.js");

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

    it("rejects a bundle over the size limit (52 KiB)", () => {
        expect(checkMainBundle("a".repeat(MAIN_MAX_BYTES + 1))).not.toEqual([]);
        expect(checkMainBundle("a".repeat(MAIN_MAX_BYTES))).toEqual([]);
    });
});

describe("build output", () => {
    it.skipIf(!existsSync(mainPath))("the built MAIN bundle passes the guard", () => {
        expect(checkMainBundle(readFileSync(mainPath, "utf8"))).toEqual([]);
    });
});
