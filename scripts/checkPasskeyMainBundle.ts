// Build-output guard for the passkey bundles (PASSKEYS_PLAN 13.5, F-26, F-10). It fails the build when the
// MAIN-world bundle names Kee or the extension, uses extension APIs, has a source map or grows past 52 KiB.
// The limit was 40 KB until F6 (the signal wrappers) needed about 4 KB more. It was raised to 48 KiB under plan V9
// (a reviewed raise). F8 (getClientCapabilities) needed about 1.4 KB more, so it was raised again to 52 KiB (a
// reviewed raise). The other rules are unchanged.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN_MAX_BYTES = 52 * 1024;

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

function main(): number {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const mainPath = resolve(root, "extension/dist/passkeys/main.global.js");
    const problems: string[] = [];
    if (!existsSync(mainPath)) problems.push(`missing ${mainPath}`);
    else problems.push(...checkMainBundle(readFileSync(mainPath, "utf8")));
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
