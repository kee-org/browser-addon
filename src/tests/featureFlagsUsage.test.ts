// @vitest-environment node
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Feature names must be defined once in src/common/FeatureFlags.ts and checked with serverAdvertises()
// (or a FeatureFlags.serverSupportsX helper). This test fails if a file reintroduces a raw feature check.
const SRC_DIR = fileURLToPath(new URL("..", import.meta.url));
const FEATURE_FLAGS_FILE = path.join(SRC_DIR, "common", "FeatureFlags.ts");
const TESTS_DIR = path.join(SRC_DIR, "tests");

const FORBIDDEN: { label: string; pattern: RegExp }[] = [
    { label: "features.includes(", pattern: /features\.includes\(/ },
    { label: "Features.includes(", pattern: /Features\.includes\(/ },
    { label: "features?.includes(", pattern: /features\?\.includes\(/ },
    { label: '.indexOf("KPRPC_', pattern: /\.indexOf\("KPRPC_/ },
    { label: "literal feature name", pattern: /"(KPRPC_[A-Z0-9_]+|BROWSER_SETTINGS_SYNC)"/ }
];

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (full !== TESTS_DIR) out.push(...sourceFiles(full));
        } else if (/\.(ts|vue)$/.test(entry.name) && full !== FEATURE_FLAGS_FILE) {
            out.push(full);
        }
    }
    return out;
}

describe("feature flag usage", () => {
    it("no source file checks a server feature with a raw string or features.includes()", () => {
        const violations: string[] = [];
        for (const file of sourceFiles(SRC_DIR)) {
            const lines = fs.readFileSync(file, "utf8").split("\n");
            lines.forEach((line, index) => {
                for (const { label, pattern } of FORBIDDEN) {
                    if (pattern.test(line)) {
                        violations.push(`${path.relative(SRC_DIR, file)}:${index + 1} (${label}): ${line.trim()}`);
                    }
                }
            });
        }
        expect(
            violations,
            `Use serverAdvertises(features, CONSTANT) or a FeatureFlags helper from src/common/FeatureFlags.ts:\n${violations.join("\n")}`
        ).toEqual([]);
    });
});
