/* eslint-disable camelcase */
// Helper for the addons.mozilla.org (AMO) API v5 and for the self-hosted Firefox update manifest.
// It is channel-agnostic (listed or unlisted); the workflow decides what to do with the answers.
// Run with: npx esno scripts/amo.ts <command> [options]. Only Node built-ins are used.
//
// Commands
//   status          --guid <id> --version <v>
//                   Asks AMO about one version of an add-on. Exit code 0 = signed (file is public),
//                   10 = not submitted, 11 = pending (awaiting review), 12 = rejected or disabled.
//                   Any other non-zero exit code means the question could not be answered (network
//                   problem, bad credentials, ...). Also appends status=, file_url= and file_hash= to
//                   $GITHUB_OUTPUT when that is set.
//   download        --guid <id> --version <v> --out <path>
//                   Downloads the signed file of a signed version and verifies it against the hash AMO
//                   reports for it.
//   update-manifest --file <update.json> --guid <id> --version <v> --link <url> --xpi <path>
//                   [--strict-min-version <v>]
//                   Appends an entry to a Firefox update manifest unless the version is already listed.
//                   The hash is computed from the XPI. Exit code 0 whether or not it changed anything;
//                   prints and sets changed=true|false in $GITHUB_OUTPUT.
//
// Environment: AMO_API_KEY and AMO_API_SECRET (the JWT issuer and secret from
// https://addons.mozilla.org/developers/addon/api/key/), optionally AMO_BASE_URL (default
// https://addons.mozilla.org/api/v5/). The secret is never logged.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_AMO_BASE_URL = "https://addons.mozilla.org/api/v5/";

export const EXIT_SIGNED = 0;
export const EXIT_MISSING = 10;
export const EXIT_PENDING = 11;
export const EXIT_REJECTED = 12;

export type VersionState = "signed" | "missing" | "pending" | "rejected";

export interface VersionStatus {
    state: VersionState;
    fileUrl?: string;
    fileHash?: string;
}

export const EXIT_CODES: Record<VersionState, number> = {
    signed: EXIT_SIGNED,
    missing: EXIT_MISSING,
    pending: EXIT_PENDING,
    rejected: EXIT_REJECTED
};

export interface UpdateEntry {
    version: string;
    update_link: string;
    update_hash: string;
    applications?: { gecko: { strict_min_version: string } };
}

function base64url(input: Buffer | string): string {
    return Buffer.from(input).toString("base64url");
}

// The token AMO expects in "Authorization: JWT <token>": HS256, with the API key as issuer. AMO
// rejects tokens that are valid for more than 5 minutes.
export function createJwt(apiKey: string, apiSecret: string, nowSeconds = Math.floor(Date.now() / 1000), jti = randomBytes(16).toString("hex"), lifetimeSeconds = 60): string {
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = base64url(JSON.stringify({ iss: apiKey, jti, iat: nowSeconds, exp: nowSeconds + lifetimeSeconds }));
    const signature = createHmac("sha256", apiSecret).update(`${header}.${payload}`).digest("base64url");
    return `${header}.${payload}.${signature}`;
}

// The version detail URL. The "v" prefix makes AMO treat the value as a version number rather than
// a numeric version id (it only does that automatically if the value contains a dot).
export function versionUrl(baseUrl: string, guid: string, version: string): string {
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    return `${base}addons/addon/${encodeURIComponent(guid)}/versions/v${encodeURIComponent(version)}/`;
}

// Turns an AMO version detail response into one of four states. "disabled" file status means
// rejected or disabled by Mozilla; "unreviewed" (or no file yet) means we are still waiting.
export function classifyVersion(httpStatus: number, body: any): VersionStatus {
    if (httpStatus === 404) return { state: "missing" };
    if (httpStatus < 200 || httpStatus >= 300) throw new Error(`Unexpected AMO response status ${httpStatus}`);
    if (body?.is_disabled === true) return { state: "rejected" };
    const file = body?.file;
    if (!file) return { state: "pending" };
    if (file.status === "public") {
        if (!file.url || !file.hash) throw new Error("AMO reports a public file without a url or hash");
        return { state: "signed", fileUrl: file.url, fileHash: file.hash };
    }
    if (file.status === "disabled") return { state: "rejected" };
    return { state: "pending" };
}

// AMO hashes look like "sha256:<hex>"; tolerate a bare hex string (treated as sha256).
export function parseHash(hash: string): { algorithm: string; hex: string } {
    const match = /^(?:([a-z0-9]+):)?([0-9a-f]+)$/i.exec(hash.trim());
    if (!match) throw new Error("Unrecognised file hash format");
    return { algorithm: (match[1] ?? "sha256").toLowerCase(), hex: match[2].toLowerCase() };
}

export function hashBuffer(data: Buffer, algorithm = "sha256"): string {
    return createHash(algorithm).update(data).digest("hex");
}

export function verifyHash(data: Buffer, expected: string): void {
    const { algorithm, hex } = parseHash(expected);
    const actual = hashBuffer(data, algorithm);
    if (actual !== hex) throw new Error(`Downloaded file ${algorithm} hash ${actual} does not match the hash AMO reports`);
}

export function buildUpdateEntry(version: string, link: string, xpi: Buffer, strictMinVersion?: string): UpdateEntry {
    const entry: UpdateEntry = { version, update_link: link, update_hash: `sha256:${hashBuffer(xpi)}` };
    if (strictMinVersion) entry.applications = { gecko: { strict_min_version: strictMinVersion } };
    return entry;
}

function formatEntry(entry: UpdateEntry, indent: string): string {
    const lines = [`${indent}{`, `${indent}    "version": ${JSON.stringify(entry.version)},`, `${indent}    "update_link": ${JSON.stringify(entry.update_link)},`];
    if (entry.applications) {
        lines.push(`${indent}    "update_hash": ${JSON.stringify(entry.update_hash)},`);
        lines.push(`${indent}    "applications": {`);
        lines.push(`${indent}        "gecko": { "strict_min_version": ${JSON.stringify(entry.applications.gecko.strict_min_version)} }`);
        lines.push(`${indent}    }`);
    } else {
        lines.push(`${indent}    "update_hash": ${JSON.stringify(entry.update_hash)}`);
    }
    lines.push(`${indent}}`);
    return lines.join("\n");
}

// Adds an entry to the end of the update list for one add-on. Does nothing if that version is
// already listed. To keep the git diff to just the new entry, the entry is spliced into the
// existing text (the file is hand-formatted in places); if that cannot be done safely the whole
// file is re-serialised with 4-space indentation instead.
export function addUpdateEntry(jsonText: string, guid: string, entry: UpdateEntry): { text: string; changed: boolean } {
    const data = JSON.parse(jsonText);
    const updates = data?.addons?.[guid]?.updates;
    if (!Array.isArray(updates)) throw new Error(`Update manifest has no updates list for ${guid}`);
    if (updates.some((u: any) => u?.version === entry.version)) return { text: jsonText, changed: false };

    const expected = JSON.stringify([...updates, entry]);
    const tail = /(\})(\s*\n\s*\]\s*\}\s*\}\s*\}\s*)$/.exec(jsonText);
    if (tail && Object.keys(data.addons).length === 1) {
        const closingIndent = /\n([ \t]*)\]/.exec(tail[2])?.[1] ?? "";
        const text = `${jsonText.slice(0, tail.index)}${tail[1]},\n${formatEntry(entry, `${closingIndent}    `)}${tail[2]}`;
        try {
            if (JSON.stringify(JSON.parse(text).addons[guid].updates) === expected) return { text, changed: true };
        } catch {
            // fall through to full re-serialisation
        }
    }
    updates.push(entry);
    const trailingNewline = jsonText.endsWith("\n") ? "\n" : "";
    return { text: `${JSON.stringify(data, null, 4)}${trailingNewline}`, changed: true };
}

// ---- Command line ----

function parseArgs(argv: string[]): Record<string, string> {
    const args: Record<string, string> = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!arg.startsWith("--")) throw new Error(`Unexpected argument ${arg}`);
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
        args[arg.slice(2)] = value;
        i++;
    }
    return args;
}

function required(args: Record<string, string>, name: string): string {
    const value = args[name];
    if (!value) throw new Error(`Missing required option --${name}`);
    return value;
}

function setOutputs(outputs: Record<string, string>) {
    const file = process.env.GITHUB_OUTPUT;
    if (!file) return;
    appendFileSync(file, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(""));
}

function credentials() {
    // Trimmed because a newline or space pasted into the GitHub secret along with the value
    // would make every token AMO receives invalid (HTTP 401).
    const apiKey = process.env.AMO_API_KEY?.trim();
    const apiSecret = process.env.AMO_API_SECRET?.trim();
    if (!apiKey || !apiSecret) throw new Error("AMO_API_KEY and AMO_API_SECRET must be set");
    return { apiKey, apiSecret, baseUrl: process.env.AMO_BASE_URL || DEFAULT_AMO_BASE_URL };
}

// Authenticated GET. Retries a few times on network errors and 5xx because the callers run
// unattended. fetch drops the Authorization header on cross-origin redirects (as for the download
// CDN), which is what we want.
async function amoGet(url: string, apiKey: string, apiSecret: string, accept = "application/json"): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, 2000 * attempt));
        try {
            const response = await fetch(url, { headers: { Authorization: `JWT ${createJwt(apiKey, apiSecret)}`, Accept: accept, "User-Agent": "kee-release-automation" } });
            if (response.status >= 500) {
                lastError = new Error(`AMO responded with HTTP ${response.status}`);
                continue;
            }
            return response;
        } catch (e) {
            lastError = e;
        }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function fetchStatus(guid: string, version: string): Promise<VersionStatus> {
    const { apiKey, apiSecret, baseUrl } = credentials();
    const response = await amoGet(versionUrl(baseUrl, guid, version), apiKey, apiSecret);
    if (response.status === 401 || response.status === 403) {
        // AMO's error body says why (for example "Unable to decode JWT" or "Signature has expired")
        // and contains nothing secret.
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(`AMO rejected the credentials (HTTP ${response.status}): ${detail || "no details given"}`);
    }
    const body = response.status === 404 ? undefined : await response.json();
    return classifyVersion(response.status, body);
}

async function commandStatus(args: Record<string, string>): Promise<number> {
    const guid = required(args, "guid");
    const version = required(args, "version");
    const result = await fetchStatus(guid, version);
    console.log(`AMO status of ${guid} version ${version}: ${result.state}`);
    setOutputs({ status: result.state, file_url: result.fileUrl ?? "", file_hash: result.fileHash ?? "" });
    return EXIT_CODES[result.state];
}

async function commandDownload(args: Record<string, string>): Promise<number> {
    const guid = required(args, "guid");
    const version = required(args, "version");
    const out = required(args, "out");
    const result = await fetchStatus(guid, version);
    if (result.state !== "signed") {
        console.error(`Version ${version} is not signed (status: ${result.state})`);
        return EXIT_CODES[result.state] || 1;
    }
    const { apiKey, apiSecret } = credentials();
    const response = await amoGet(result.fileUrl!, apiKey, apiSecret, "*/*");
    if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    verifyHash(data, result.fileHash!);
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, data);
    console.log(`Downloaded ${data.length} bytes to ${out}, hash verified (${result.fileHash})`);
    return 0;
}

function commandUpdateManifest(args: Record<string, string>): number {
    const file = required(args, "file");
    const guid = required(args, "guid");
    const version = required(args, "version");
    const link = required(args, "link");
    const xpi = readFileSync(required(args, "xpi"));
    const entry = buildUpdateEntry(version, link, xpi, args["strict-min-version"]);
    const { text, changed } = addUpdateEntry(readFileSync(file, "utf8"), guid, entry);
    if (changed) {
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, text);
        renameSync(tmp, file);
        console.log(`Added version ${version} to ${file}`);
    } else {
        console.log(`Version ${version} is already in ${file}; nothing to do`);
    }
    setOutputs({ changed: String(changed) });
    return 0;
}

export async function main(argv: string[]): Promise<number> {
    const [command, ...rest] = argv;
    const args = parseArgs(rest);
    switch (command) {
        case "status":
            return commandStatus(args);
        case "download":
            return commandDownload(args);
        case "update-manifest":
            return commandUpdateManifest(args);
        default:
            throw new Error(`Unknown command '${command ?? ""}'. Expected status, download or update-manifest.`);
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).then(
        code => process.exit(code),
        e => {
            console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
            process.exit(1);
        }
    );
}
