// Warns when the bundled public suffix list (src/common/PublicSuffixListData.ts) has not been changed in
// git for more than 120 days (passkeys plan 8.2 and decision 17). It only prints a GitHub-style warning
// and always exits 0, so it cannot break a build. Run with: npx tsx scripts/checkPslAge.ts
//
// The age is measured from the date of the last commit that touched the file, which is the closest
// available proxy for when the list was last refreshed from publicsuffix.org.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_AGE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pslFile = "src/common/PublicSuffixListData.ts";

function lastChangeMs(): number | null {
    try {
        const out = execFileSync("git", ["log", "-1", "--format=%ct", "--", pslFile], { cwd: root, encoding: "utf8" });
        const seconds = Number(out.trim());
        return out.trim() === "" || !Number.isFinite(seconds) ? null : seconds * 1000;
    } catch {
        return null;
    }
}

function warningFor(changedMs: number | null, nowMs: number): string | null {
    if (changedMs === null) return `::warning::Could not determine the age of ${pslFile} (no git history).`;
    const ageDays = Math.floor((nowMs - changedMs) / DAY_MS);
    if (ageDays <= MAX_AGE_DAYS) return null;
    return `::warning::${pslFile} was last changed ${ageDays} days ago (limit ${MAX_AGE_DAYS}). Refresh the public suffix list.`;
}

const warning = warningFor(lastChangeMs(), Date.now());
if (warning) process.stderr.write(`${warning}\n`);
