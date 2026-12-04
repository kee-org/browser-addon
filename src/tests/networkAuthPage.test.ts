import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Static checks on the network auth window: an extension page with no markup injection, no route into
// the background, no shared Kee state, and no string keys that are missing from the locale file.
const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const src = (rel: string) => readFileSync(join(root, rel), "utf8");
// Code only: full-line and trailing // comments are removed so that comment text cannot trip a scan.
const code = (rel: string) => src(rel).replace(/(^|\s)\/\/[^\n]*/g, "$1");
const dialogsDir = join(root, "src/dialogs");
const dialogFiles = readdirSync(dialogsDir).filter(
    f => /^(NetworkAuth|networkAuth|KeeNetworkAuth)|sanitise/.test(f) && !f.endsWith(".test.ts") && /\.(ts|vue|html)$/.test(f)
);

describe("network auth window page", () => {
    it("has the planned source files and no old stylesheet", () => {
        for (const f of ["NetworkAuth.html", "NetworkAuth.ts", "KeeNetworkAuth.vue", "networkAuthSession.ts", "networkAuthView.ts"]) {
            expect(existsSync(join(dialogsDir, f)), f).toBe(true);
        }
        expect(existsSync(join(root, "src/assets/styles/NetworkAuth.css"))).toBe(false);
    });

    for (const file of dialogFiles) {
        it(`${file} renders text only: no v-html, innerHTML or document.write`, () => {
            expect(code(`src/dialogs/${file}`)).not.toMatch(/v-html|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
        });

        it(`${file} does not import background code, the Port singleton, or the Pinia store`, () => {
            expect(code(`src/dialogs/${file}`)).not.toMatch(/common\/port|from\s+["'][^"']*\bstore\b|pinia|background\//);
        });
    }

    it("the login form never logs, stores or puts the typed login anywhere but the session call", () => {
        const vue = code("src/dialogs/KeeNetworkAuth.vue");
        expect(vue).not.toMatch(/console\.|KeeLog|localStorage|sessionStorage|indexedDB|history\.|location\.|window\.open/);
        // The only place the typed password leaves the component is the session's submitManual call.
        expect(vue.match(/submitManual\(/g)).toHaveLength(1);
    });

    it("the HTML page loads the network auth entry script", () => {
        expect(src("src/dialogs/NetworkAuth.html")).toMatch(/src="\.\/NetworkAuth\.ts"/);
    });

    it("the entry connects the network auth port name from the shared protocol module", () => {
        expect(src("src/dialogs/NetworkAuth.ts")).toMatch(/NETWORK_AUTH_PORT_NAME/);
        expect(src("src/common/networkAuthMessages.ts")).toMatch(/export const NETWORK_AUTH_PORT_NAME = "networkAuthDialog"/);
    });

    it("vite.config.ts still has the networkAuth input", () => {
        expect(src("vite.config.ts")).toMatch(/networkAuth: r\("src\/dialogs\/NetworkAuth\.html"\)/);
    });
});

describe("locale keys used by the network auth window exist in en/messages.json", () => {
    const messages = JSON.parse(src("_locales/en/messages.json")) as Record<string, unknown>;
    const keys = new Set<string>();
    for (const file of dialogFiles) {
        for (const match of src(`src/dialogs/${file}`).matchAll(/["'](network_auth[a-z0-9_]*)["']/g)) keys.add(match[1]);
    }

    it("finds the keys it is meant to check", () => {
        expect(keys.size).toBeGreaterThan(10);
    });

    for (const key of keys) {
        it(`${key} is defined`, () => {
            expect(messages[key], key).toBeDefined();
        });
    }
});
