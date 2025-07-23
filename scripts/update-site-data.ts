// Regenerates src/common/siteData/appleQuirks.json from apple/password-manager-resources.
//
//   npm run update:site-data                    # uses PINNED_COMMIT below
//   npm run update:site-data -- --commit <sha>  # bump or test another commit
//   npm run update:site-data -- --commit latest # the current default-branch HEAD (used by the weekly workflow)
//
// Bump the pin by running with --commit <sha> (or latest), then copying that sha into PINNED_COMMIT
// and into NOTICE.md. The data file records the commit it came from.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildAppleQuirks, serializeAppleQuirks, APPLE_SOURCE_URL } from "../src/common/siteData/validate";

/** The commit of apple/password-manager-resources that the committed data is generated from. */
const PINNED_COMMIT = "2f72ab38f8b252ad0b7698e4440efb9a2710aa9d";

const REPO_PATH = "apple/password-manager-resources";
const OUTPUT = fileURLToPath(new URL("../src/common/siteData/appleQuirks.json", import.meta.url));
const SHA = /^[0-9a-f]{40}$/;

function parseCommitArg(argv: string[]): string {
    const index = argv.indexOf("--commit");
    if (index < 0) return PINNED_COMMIT;
    const value = argv[index + 1];
    if (!value) throw new Error("--commit needs a value (a 40-character SHA or 'latest')");
    if (value === "latest") return resolveLatest();
    if (!SHA.test(value)) throw new Error(`--commit is not a 40-character lowercase SHA: ${value}`);
    return value;
}

function resolveLatest(): string {
    const out = execFileSync("git", ["ls-remote", `${APPLE_SOURCE_URL}.git`, "HEAD"], { encoding: "utf8" });
    const sha = out.split(/\s+/)[0];
    if (!SHA.test(sha ?? "")) throw new Error(`could not resolve HEAD of ${APPLE_SOURCE_URL}`);
    return sha;
}

async function fetchJson(commit: string, file: string): Promise<unknown> {
    const url = `https://raw.githubusercontent.com/${REPO_PATH}/${commit}/quirks/${file}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`GET ${url} failed: HTTP ${response.status}`);
    return response.json();
}

function printDataset(name: string, report: { kept: number; dropped: { domain: string; reason: string }[] }) {
    console.log(`${name}: kept ${report.kept}, dropped ${report.dropped.length}`);
    const byReason = new Map<string, number>();
    for (const d of report.dropped) byReason.set(d.reason, (byReason.get(d.reason) ?? 0) + 1);
    for (const [reason, count] of [...byReason].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${count} x ${reason}`);
    }
    for (const d of report.dropped.slice(0, 5)) console.log(`    e.g. ${d.domain}: ${d.reason}`);
}

async function main() {
    const commit = parseCommitArg(process.argv.slice(2));
    console.log(`Fetching quirks/ at ${commit}`);
    const [passwordRules, changePasswordUrls] = await Promise.all([
        fetchJson(commit, "password-rules.json"),
        fetchJson(commit, "change-password-URLs.json")
    ]);
    const { data, report } = buildAppleQuirks({ passwordRules, changePasswordUrls }, commit);
    const json = serializeAppleQuirks(data);
    writeFileSync(OUTPUT, json);

    printDataset("passwordRules", report.passwordRules);
    printDataset("changePasswordUrls", report.changePasswordUrls);
    console.log(`Wrote ${OUTPUT} (${json.length} bytes)`);
}

main().catch(error => {
    console.error(`update-site-data failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
});
