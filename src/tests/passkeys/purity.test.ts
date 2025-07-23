import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// WP3 acceptance: the shared passkey modules have no browser, store, UI or logging dependencies, so that
// the MAIN-world and bridge bundles and the background can all import them safely.
const passkeysDir = join(dirname(fileURLToPath(import.meta.url)), "../../passkeys");
const moduleFiles = readdirSync(passkeysDir).filter(f => f.endsWith(".ts"));

const forbiddenImport = /(^|\/)(chrome|browser|vue|pinia|store|background|page|dialogs|common)(\/|$)|configManager|KeeLog|Logger/;

function importsOf(source: string): string[] {
    const specs: string[] = [];
    const pattern = /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of source.matchAll(pattern)) specs.push(match[1] ?? match[2]);
    return specs;
}

describe("passkey pure modules", () => {
    it("exists", () => {
        expect(moduleFiles.length).toBeGreaterThanOrEqual(10);
    });

    for (const file of moduleFiles) {
        it(`${file} imports only sibling passkey modules`, () => {
            const source = readFileSync(join(passkeysDir, file), "utf8");
            for (const spec of importsOf(source)) {
                expect(spec.startsWith("./"), `${file} imports ${spec}`).toBe(true);
                expect(forbiddenImport.test(spec), `${file} imports ${spec}`).toBe(false);
            }
        });

        it(`${file} uses no console, Buffer, chrome/browser globals or Vue`, () => {
            const source = readFileSync(join(passkeysDir, file), "utf8");
            const stripped = source.replace(/\/\/.*$/gm, "");
            expect(stripped).not.toMatch(/\bconsole\./);
            expect(stripped).not.toMatch(/\bBuffer\b/);
            expect(stripped).not.toMatch(/\bchrome\./);
            expect(stripped).not.toMatch(/\bbrowser\./);
            expect(stripped).not.toMatch(/\bref\(|\bcomputed\(/);
        });
    }
});
