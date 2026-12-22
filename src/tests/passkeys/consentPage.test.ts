import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// WP6 acceptance (static): the consent window is an extension page with no route into the page, no
// markup injection, no shared Kee state and no string keys that are missing from the locale file.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const src = (rel: string) => readFileSync(join(root, rel), "utf8");
// Code only: full-line and trailing // comments are removed so that comment text cannot trip a scan.
const code = (rel: string) => src(rel).replace(/(^|\s)\/\/[^\n]*/g, "$1");
const dialogsDir = join(root, "src/dialogs");
const dialogFiles = readdirSync(dialogsDir).filter(f => /passkeyConsent|KeePasskeyConsent|sanitise/.test(f) && !f.endsWith(".test.ts"));

describe("consent window page (F-01, SI-9, SI-13)", () => {
    it("has the four planned source files", () => {
        for (const f of ["passkeyConsent.html", "passkeyConsent.ts", "KeePasskeyConsent.vue"]) {
            expect(existsSync(join(dialogsDir, f)), f).toBe(true);
        }
        // The sanitiser is shared, so it lives in src/common and is not duplicated in the dialogs.
        expect(existsSync(join(root, "src/common/displaySanitise.ts"))).toBe(true);
    });

    for (const file of dialogFiles) {
        it(`${file} renders text only: no v-html, innerHTML or document.write`, () => {
            expect(code(`src/dialogs/${file}`)).not.toMatch(/v-html|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
        });

        it(`${file} does not import the Port singleton, the Pinia store, background code`, () => {
            expect(code(`src/dialogs/${file}`)).not.toMatch(/common\/port|from\s+["'][^"']*\bstore\b|pinia|background\//);
        });
    }

    it("the HTML page is the only entry, and loads the passkey dialog script", () => {
        expect(src("src/dialogs/passkeyConsent.html")).toMatch(/src="\.\/passkeyConsent\.ts"/);
    });

    it("F-01: vite.config.ts has the passkeyConsent input next to srp and networkAuth", () => {
        expect(src("vite.config.ts")).toMatch(/passkeyConsent: r\("src\/dialogs\/passkeyConsent\.html"\)/);
    });

    it("F-01: the consent page is not web accessible", () => {
        const manifest = existsSync(join(root, "src/manifest.ts")) ? src("src/manifest.ts") : "";
        expect(manifest).not.toMatch(/passkeyConsent/);
    });
});

describe("locale keys used by passkey code exist in en/messages.json", () => {
    const messages = JSON.parse(src("_locales/en/messages.json")) as Record<string, unknown>;
    const sourceFiles = [
        ...readdirSync(dialogsDir).filter(f => /\.(ts|vue|html)$/.test(f) && !f.endsWith(".test.ts")).map(f => `src/dialogs/${f}`),
        ...readdirSync(join(root, "src/background/passkeys")).map(f => `src/background/passkeys/${f}`),
        "src/settings/index.html",
        "src/settings/main.ts"
    ];
    const keys = new Set<string>();
    for (const file of sourceFiles) {
        for (const match of src(file).matchAll(/["'](passkey_[a-z0-9_]+|pref_passkeys[A-Za-z_]*)["']/g)) keys.add(match[1]);
    }

    it("finds the keys it is meant to check", () => {
        expect(keys.size).toBeGreaterThan(20);
    });

    for (const key of keys) {
        it(`${key} is defined`, () => {
            expect(messages[key], key).toBeDefined();
        });
    }
});
