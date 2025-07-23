// Build-output guard for the passkey bundles (PASSKEYS_PLAN 13.5, F-26, F-10). It fails the build when the
// MAIN-world bundle names Kee or the extension, uses extension APIs, has a source map or grows past 40 KB, and
// when the background bundle contains the e2e-only passkey branch outside an e2e build.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN_MAX_BYTES = 40 * 1024;
export const E2E_MARKER = "E2E_PASSKEY_EVENT_SESSION_ENABLED";

// [Review F-26] A bare /kee/i would also match "keep" and "keen"; the word-bounded form does not.
const MAIN_FORBIDDEN: { name: string; pattern: RegExp }[] = [
    { name: "the word kee", pattern: /(^|[^a-z])kee([^a-z]|$)/i },
    { name: "keepass, kprpc, keevault or kee.pm", pattern: /keepass|kprpc|keevault|kee\.pm/i },
    { name: "chrome extension API", pattern: /chrome\.(runtime|storage|scripting)/ },
    { name: "browser extension API", pattern: /browser\.(runtime|storage)/ },
    { name: "source map comment", pattern: /sourceMappingURL/ },
    { name: "moz-extension", pattern: /moz-extension/ },
    { name: "chrome-extension", pattern: /chrome-extension/ },
    { name: "Vue", pattern: /Vue/ },
    { name: "pinia", pattern: /pinia/ }
];

// Returns the list of violations in the MAIN bundle text (empty when it passes).
export function checkMainBundle(text: string): string[] {
    const problems: string[] = [];
    for (const rule of MAIN_FORBIDDEN) {
        if (rule.pattern.test(text)) problems.push(`MAIN bundle contains ${rule.name}`);
    }
    if (Buffer.byteLength(text, "utf8") > MAIN_MAX_BYTES) problems.push(`MAIN bundle is larger than ${MAIN_MAX_BYTES} bytes`);
    return problems;
}

// The background bundle must contain the e2e branch only in an e2e build (VITE_KEE_E2E=1).
export function checkBackgroundBundle(text: string, e2eBuild: boolean): string[] {
    const present = text.includes(E2E_MARKER);
    if (!e2eBuild && present) return ["background bundle contains the e2e passkey branch outside an e2e build"];
    if (e2eBuild && !present) return ["e2e build does not contain the e2e passkey branch (define not applied?)"];
    return [];
}

function main(): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const mainPath = resolve(root, "extension/dist/passkeys/main.global.js");
    const backgroundPath = resolve(root, "extension/dist/background/index.js");
    const problems: string[] = [];
    if (!existsSync(mainPath)) problems.push(`missing ${mainPath}`);
    else problems.push(...checkMainBundle(readFileSync(mainPath, "utf8")));
    if (!existsSync(backgroundPath)) problems.push(`missing ${backgroundPath}`);
    else problems.push(...checkBackgroundBundle(readFileSync(backgroundPath, "utf8"), process.env.VITE_KEE_E2E === "1"));
    if (problems.length === 0) {
        console.log("passkey bundle guard: passed");
        return 0;
    }
    for (const problem of problems) console.error(`passkey bundle guard: ${problem}`);
    return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main();
}
