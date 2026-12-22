import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// WP5 isolation (PASSKEYS_PLAN 6.9, 16.1 pageIsolation.test.ts): the MAIN and bridge code is separate from the
// store, models, background and page code, and the existing page and page state have no passkey references.
const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

function filesUnder(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? filesUnder(path) : path.endsWith(".ts") ? [path] : [];
    });
}

function importsOf(source: string): string[] {
    const specs: string[] = [];
    const pattern = /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of source.matchAll(pattern)) specs.push(match[1] ?? match[2]);
    return specs;
}

const MAIN_ALLOWED = ["../base64url", "../optionsSchema", "../messages", "../errors", "../constants"];
const forbidden = /(^|\/)(store|model|background|page|dialogs|common)(\/|$)|\bKeeLog\b|configManager/;

describe("passkey MAIN and bridge isolation", () => {
    const mainFiles = filesUnder(join(srcRoot, "passkeys/main"));
    const bridgeFiles = filesUnder(join(srcRoot, "passkeys/bridge"));

    it("the MAIN folder exists and is not empty", () => {
        expect(mainFiles.length).toBeGreaterThan(0);
    });

    for (const file of mainFiles) {
        it(`${file.split("passkeys/")[1]} imports only the allowed shared modules`, () => {
            const source = readFileSync(file, "utf8");
            for (const spec of importsOf(source)) {
                const ok = spec.startsWith("./") || MAIN_ALLOWED.some(a => spec === a || spec.startsWith(`${a}/`));
                expect(ok, `${file} imports ${spec}`).toBe(true);
                expect(forbidden.test(spec), `${file} imports ${spec}`).toBe(false);
            }
        });

        it(`${file.split("passkeys/")[1]} makes no extension API or console calls`, () => {
            const stripped = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "");
            expect(stripped).not.toMatch(/\bchrome\.|\bbrowser\./);
            expect(stripped).not.toMatch(/\bconsole\./);
            expect(stripped).not.toMatch(/patch Function\.prototype\.toString|Function\.prototype\.toString\s*=/);
        });
    }

    for (const file of bridgeFiles) {
        it(`${file.split("passkeys/")[1]} does not import the store, models, background or page code`, () => {
            const source = readFileSync(file, "utf8");
            for (const spec of importsOf(source)) {
                expect(forbidden.test(spec), `${file} imports ${spec}`).toBe(false);
            }
        });
    }

    // The one passkey reference the page may have (F3): the background's offer, which carries a single boolean
    // (Action.PasskeyOffer and the passkeyOffer field). Nothing else about a credential reaches the page.
    const OFFER_REFERENCES = /Action\.PasskeyOffer|m\.passkeyOffer/g;

    it("the page, page state and store have no passkey references, except the sign-in offer boolean (F3)", () => {
        const targets = [...filesUnder(join(srcRoot, "page")), join(srcRoot, "background/pageState.ts"), ...filesUnder(join(srcRoot, "store"))];
        for (const file of targets) {
            expect(readFileSync(file, "utf8").replace(OFFER_REFERENCES, ""), file).not.toMatch(/passkey/i);
        }
    });

    it("the page reads only the offer's boolean from the background (F3, SI-13)", () => {
        const page = readFileSync(join(srcRoot, "page/page.ts"), "utf8");
        expect(page).toContain("m.passkeyOffer.available === true");
        expect(page.match(/passkeyOffer/g)).toHaveLength(2);
    });
});
