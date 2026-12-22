import https from "https";
import { randomBytes } from "crypto";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { TlsMaterial } from "./tls";
import {
    MockDatabase,
    MockEntry,
    v1Database,
    v1Entry,
    v2Database,
    v2Entry,
    v2Icons,
    WireBehaviour
} from "./vaultModel";
import { applyWrite, parseV1Write, parseV2Write, WireError } from "./writeRules";
import { generateFromProfile, parseProfileCall } from "./passwordProfile";
import { PasskeyModel } from "./passkeyModel";
import { defaultVault } from "./fixtures";

// The mock Kee Vault web app. It answers the event session (see CLAUDE.md, "Kee Vault event
// session") with a small KPRPC server implemented in Node, while a page at the vault origin
// relays the messages between the extension's content script and this process:
//
//   extension <-> vault content script <-> page (lib/linkContentScriptToKeeVaultWebsite.js)
//             <-> HTTP/SSE to this server (page relay) <-> handleRpc() here
//
// Requests are recorded in `calls` for the tests to inspect. Calls that a real server would
// reject (unknown methods, and v2 methods without KPRPC_FEATURE_DTO_V2_R2) are answered with a
// JSON-RPC error and also recorded in `unexpected`, so that tests can fail on them.

export const VAULT_HOST = "app-dev.kee.pm";
export const VAULT_PORT = 8087;
export const VAULT_ORIGIN = `https://${VAULT_HOST}:${VAULT_PORT}`;

// Features required by the extension (src/common/FeatureFlags.ts `required`) plus features a
// Kee Vault web app advertises. Tests add DTO features on top of these.
export const BASE_FEATURES = [
    "KPRPC_FEATURE_VERSION_1_6",
    "KPRPC_GENERAL_CLIENTS",
    "KPRPC_SECURITY_FIX_20200729",
    "KPRPC_FEATURE_BROWSER_HOSTED",
    "KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING",
    "BROWSER_SETTINGS_SYNC"
];
export const FEATURE_DTO_V2 = "KPRPC_FEATURE_DTO_V2";
export const FEATURE_DTO_V2_R2 = "KPRPC_FEATURE_DTO_V2_R2";
export const FEATURE_CUSTOM_PASSWORD_PROFILE = "KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE";
// Server-advertised: AddEntry/UpdateEntry accept expiryTime (see writeRules.ts). Not offered by the client.
export const FEATURE_ENTRY_EXPIRY_WRITE = "KPRPC_FEATURE_ENTRY_EXPIRY_WRITE";
// Server-advertised: the passkey methods (passkeyModel.ts). Advertised only by tests that ask for it, so
// every other test sees a server without passkeys.
export const FEATURE_PASSKEYS = "KPRPC_FEATURE_PASSKEYS";

const PASSKEY_METHODS = new Set([
    "FindPasskeys",
    "CreatePasskey",
    "GetPasskeyAssertion",
    "GetPasskeyCapabilities",
    "RemovePasskey",
    "SignalPasskeys"
]);

const V2_METHODS = new Set([
    "AllDatabasesAndIcons",
    "AllDatabases",
    "FindEntries",
    "AddEntry",
    "UpdateEntry",
    "AllIcons"
]);

// Back up on use (DTO v2 R2): the generator's methods that do not store a backup, and the call that
// stores it. A server without R2 does not have them.
const BACKUP_ON_USE_METHODS = new Set([
    "GeneratePasswordWithoutBackup",
    "GeneratePasswordFromProfileWithoutBackup",
    "BackupGeneratedPassword"
]);

export interface RecordedCall {
    id: number | string | null;
    method: string;
    params: unknown;
}

export interface UnexpectedCall {
    method: string;
    reason: string;
}

// A message the page or extension reported to the server, e.g. a protocol error.
export interface ProtocolEvent {
    body: unknown;
}

interface RpcSuccess {
    result: unknown;
}
interface RpcFailure {
    error: { code: number; message: string };
}

export class KeeVaultMock {
    features: string[] = [...BASE_FEATURES];
    databases: MockDatabase[] = defaultVault();
    // When set, the generator answers with this password (the marketing captures use a realistic one).
    fixedPassword: string | null = null;
    calls: RecordedCall[] = [];
    private generatedCount = 0;
    // The Kee settings stored in the vault. null (the default) means the server does not sync settings. Set it to
    // { settings: {}, version: -1 } for a Kee Vault 2 vault that has none stored yet.
    addonSettings: { settings: Record<string, unknown>; version: number } | null = null;
    // A locked vault reports no database and refuses settings writes, as Kee Vault 2 does. It still sends addonSettings,
    // the settings it had when it was last open, unless settingsKnown is false (not opened since the app started): then
    // the reply has no config at all.
    locked = false;
    settingsKnown = true;
    unexpected: UnexpectedCall[] = [];
    protocolEvents: ProtocolEvent[] = [];
    // The passkey methods and their switches (no open database, delay, canCreate, corrupt next reply).
    readonly passkeys = new PasskeyModel();

    private server: Server | null = null;
    private sseClients = new Set<ServerResponse>();
    private idSeq = 0;
    private signalSeq = 0;

    constructor(private readonly tls: TlsMaterial) {}

    get sseClientCount(): number {
        return this.sseClients.size;
    }

    async start(): Promise<void> {
        this.server = https.createServer({ key: this.tls.key, cert: this.tls.cert }, (req, res) =>
            this.route(req, res)
        );
        await new Promise<void>((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(VAULT_PORT, "127.0.0.1", () => resolve());
        });
    }

    async stop(): Promise<void> {
        for (const client of this.sseClients) client.end();
        this.sseClients.clear();
        const server = this.server;
        this.server = null;
        if (!server) return;
        await new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        });
    }

    // Restores the default features, databases and recordings. The vault page must be reloaded
    // afterwards for a new feature list to take effect (the page advertises it at startup).
    reset(): void {
        this.features = [...BASE_FEATURES];
        this.databases = defaultVault();
        this.addonSettings = null;
        this.locked = false;
        this.settingsKnown = true;
        this.calls = [];
        this.unexpected = [];
        this.protocolEvents = [];
        this.passkeys.reset();
    }

    // Methods called so far, in call order.
    methodsCalled(): string[] {
        return this.calls.map(c => c.method);
    }

    // The databases a database list request reports, and the config sent with them to an event session
    private listedDatabases(): MockDatabase[] {
        return this.locked ? [] : this.databases;
    }

    private withConfig<T extends object>(result: T): T & { config?: KeeVaultMock["addonSettings"] } {
        if (this.locked && !this.settingsKnown) return result;
        return { ...result, config: this.addonSettings };
    }

    callsTo(method: string): RecordedCall[] {
        return this.calls.filter(c => c.method === method);
    }

    // Pushes a KPRPCListener signal to the page, as KeePassRPC does when KeePass changes state.
    // Code 4 (database opened) and 8, 11 and similar trigger a full refresh in the extension.
    signal(code: number): void {
        const message = {
            jsonrpc: "2.0",
            method: "KPRPCListener",
            params: [code],
            id: `signal-${++this.signalSeq}`
        };
        const data = `data: ${JSON.stringify(message)}\n\n`;
        for (const client of this.sseClients) client.write(data);
    }

    // Exposed for tests that want to exercise the RPC layer directly (no browser).
    async handleRpc(raw: string): Promise<string | null> {
        let req: { id?: number | string | null; method?: string; params?: unknown };
        try {
            req = JSON.parse(raw);
        } catch {
            return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        }
        const method = String(req.method);
        // A slow server: FindPasskeys holds its reply (the extension must then fall through, see passkeyModel.ts).
        if (method === "FindPasskeys" && this.passkeys.findDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, this.passkeys.findDelayMs));
        }
        const outcome = this.dispatch(method, req.params ?? null);
        this.calls.push({ id: req.id ?? null, method, params: req.params ?? null });
        if (req.id === undefined) return null;
        const response: Record<string, unknown> = { jsonrpc: "2.0", id: req.id };
        if ("error" in outcome) response.error = outcome.error;
        else response.result = outcome.result;
        return JSON.stringify(response);
    }

    private dispatch(method: string, params: unknown): RpcSuccess | RpcFailure {
        if (V2_METHODS.has(method) && !this.features.includes(FEATURE_DTO_V2_R2)) {
            return this.reject(method, `requires ${FEATURE_DTO_V2_R2} to be advertised`);
        }
        if (PASSKEY_METHODS.has(method) && !this.features.includes(FEATURE_PASSKEYS)) {
            return this.reject(method, `requires ${FEATURE_PASSKEYS} to be advertised`);
        }
        if (BACKUP_ON_USE_METHODS.has(method) && !this.features.includes(FEATURE_DTO_V2_R2)) {
            return this.reject(method, `requires ${FEATURE_DTO_V2_R2} to be advertised`);
        }
        if (
            (method === "GeneratePasswordFromProfile" || method === "GeneratePasswordFromProfileWithoutBackup") &&
            !this.features.includes(FEATURE_CUSTOM_PASSWORD_PROFILE)
        ) {
            return this.reject(method, `requires ${FEATURE_CUSTOM_PASSWORD_PROFILE} to be advertised`);
        }
        const p = (Array.isArray(params) ? params : []) as unknown[];
        switch (method) {
            case "GetAllDatabases":
                return { result: this.withConfig({ dbs: this.listedDatabases().map(v1Database) }) };
            case "FindLogins": {
                const found = this.findEntries(p[0] as string[], p[5] as string, p[6] as string);
                return { result: found.map(({ entry, db }) => v1Entry(entry, db)) };
            }
            case "AddLogin":
                return this.writeEntry("AddLogin", p[0], p[2] as string, "add", null, 2, "v1");
            case "UpdateLogin":
                return this.writeEntry("UpdateLogin", p[0], p[3] as string, "update", p[1] as string, p[2] as number, "v1");
            // An event session (Kee Vault) wraps the list as { dbs, config } for both DTO versions
            case "AllDatabasesAndIcons":
                return {
                    result: this.withConfig({
                        dbs: this.listedDatabases().map(db => ({ database: v2Database(db), icons: v2Icons(db) }))
                    })
                };
            case "AllDatabases":
                return { result: this.withConfig({ dbs: this.listedDatabases().map(v2Database) }) };
            case "FindEntries": {
                const found = this.findEntries(p[0] as string[], p[2] as string, p[3] as string);
                return { result: found.map(({ entry, db }) => v2Entry(entry, db)) };
            }
            case "AddEntry":
                return this.writeEntry("AddEntry", p[0], p[2] as string, "add", null, 2, "v2");
            case "UpdateEntry":
                return this.writeEntry("UpdateEntry", p[0], p[3] as string, "update", p[1] as string, p[2] as number, "v2");
            case "AllIcons": {
                const db = this.databases.find(d => d.fileName === p[0]);
                return { result: db && db.iconCollectionOpen !== false ? v2Icons(db) : null };
            }
            case "GetPasswordProfiles":
                // Kee Vault returns the display titles of its generator presets, not their internal names
                return { result: ["Pronounceable", "Medium security", "High security", "Very high security", "4-digit PIN"] };
            case "GeneratePassword":
                // A different password each time, so that a change is always seen by the generator
                this.generatedCount += 1;
                return { result: `Mock-${String(p[0])}-${this.generatedCount}` };
            case "GeneratePasswordWithoutBackup":
                if (p.length !== 1 || typeof p[0] !== "string") {
                    return this.reject(method, "GeneratePasswordWithoutBackup takes a profile name");
                }
                if (this.fixedPassword !== null) return { result: this.fixedPassword };
                this.generatedCount += 1;
                return { result: `Mock-${String(p[0])}-${this.generatedCount}` };
            case "GeneratePasswordFromProfile":
                try {
                    return { result: generateFromProfile(parseProfileCall(p).profile) };
                } catch (e) {
                    if (e instanceof WireError) return this.reject(method, e.message);
                    throw e;
                }
            case "GeneratePasswordFromProfileWithoutBackup":
                try {
                    return { result: generateFromProfile(parseProfileCall(p, false).profile) };
                } catch (e) {
                    if (e instanceof WireError) return this.reject(method, e.message);
                    throw e;
                }
            case "BackupGeneratedPassword":
                // Stores the backup of a password the user used. Only the password and the url are checked here.
                if (p.length !== 2 || typeof p[0] !== "string" || p[0].length === 0 || typeof p[1] !== "string") {
                    return this.reject(method, "BackupGeneratedPassword takes a non-empty password and a url");
                }
                return { result: null };
            case "FindPasskeys":
            case "CreatePasskey":
            case "GetPasskeyAssertion":
                return this.passkeyCall(method, p[0]);
            case "GetPasskeyCapabilities":
                return this.passkeyCall(method, null);
            case "RemovePasskey":
            case "SignalPasskeys":
                return this.passkeyCall(method, p[0]);
            case "UpdateAddonSettings":
                // Kee Vault 2 refuses it while locked. Kee must not send it then, so it is reported as unexpected.
                if (this.locked) return this.reject(method, "No database is open.");
                // Kee Vault 2 merges the settings into the stored ones, saves the vault even when nothing changed,
                // and signals the save
                if (this.addonSettings) {
                    this.addonSettings = {
                        settings: { ...this.addonSettings.settings, ...(p[0] as Record<string, unknown>) },
                        version: p[1] as number
                    };
                    setTimeout(() => this.signal(8), 0);
                }
                return { result: null };
            default:
                return this.reject(method, "method not implemented by the mock");
        }
    }

    private passkeyCall(method: string, request: unknown): RpcSuccess | RpcFailure {
        const reply = this.passkeys.call(method, request, this.databases, Date.now());
        if ("error" in reply) return reply;
        // KeePass saves the database before it answers a create, and KeePassRPC reports that save (signal 8).
        if (method === "CreatePasskey") this.signal(8);
        return { result: reply.result };
    }

    private reject(method: string, reason: string): RpcFailure {
        this.unexpected.push({ method, reason });
        return { error: { code: -32601, message: `${method}: ${reason}` } };
    }

    private findEntries(
        urls: string[] | undefined,
        uuid: string | undefined,
        dbFileName: string | undefined
    ): { entry: MockEntry; db: MockDatabase }[] {
        const dbs = dbFileName ? this.databases.filter(d => d.fileName === dbFileName) : this.databases;
        const out: { entry: MockEntry; db: MockDatabase }[] = [];
        for (const db of dbs) {
            for (const entry of db.entries) {
                // A real server returns the entry for an explicit uuid regardless of its URLs.
                const matches = uuid ? entry.uniqueID === uuid : this.urlsMatch(entry, urls);
                if (matches) out.push({ entry, db });
            }
        }
        return out;
    }

    private urlsMatch(entry: MockEntry, urls: string[] | undefined): boolean {
        if (!urls || urls.length === 0) return true;
        const hosts = urls.map(hostOf);
        return entry.urls.some(u => hosts.includes(hostOf(u)));
    }

    // AddEntry, UpdateEntry, AddLogin and UpdateLogin. The parse rules (what the server refuses and
    // what it stores) are in writeRules.ts. A refused write is answered with a JSON-RPC error and is
    // recorded as unexpected, so the test fails.
    private writeEntry(
        method: string,
        dto: unknown,
        dbFileName: string,
        mode: "add" | "update",
        oldUuid: string | null,
        urlMergeMode: number,
        dialect: "v1" | "v2"
    ): RpcSuccess | RpcFailure {
        const db = this.databases.find(d => d.fileName === dbFileName);
        if (!db) return this.reject(method, `unknown database ${dbFileName}`);
        let target: MockEntry | undefined;
        if (mode === "update") {
            target = db.entries.find(e => e.uniqueID === oldUuid);
            if (!target) return this.reject(method, `oldLoginUUID ${oldUuid} could not be resolved`);
        }
        let entry: MockEntry;
        try {
            const parsed =
                dialect === "v2"
                    ? parseV2Write(dto, db, target, mode === "add", {
                          acceptsExpiry: this.features.includes(FEATURE_ENTRY_EXPIRY_WRITE)
                      })
                    : parseV1Write(dto, db, target);
            // A new entry gets a new UUID. The uniqueID the client sent is ignored (§1.3).
            entry = applyWrite(parsed, target, mode === "add" ? { uniqueID: this.newUniqueId(), dbFileName } : null, urlMergeMode);
        } catch (e) {
            if (e instanceof WireError) return this.reject(method, e.message);
            throw e;
        }
        if (mode === "add") db.entries.push(entry);
        const wire = dialect === "v2" ? v2Entry : v1Entry;
        return { result: wire(entry, db) };
    }

    private newUniqueId(): string {
        return randomBytes(16).toString("base64");
    }

    private route(req: IncomingMessage, res: ServerResponse): void {
        const path = (req.url ?? "/").split("?")[0];
        if (req.method === "GET" && path === "/events") return this.openEventStream(res);
        if (req.method === "POST" && path === "/rpc") {
            return readBody(req, body => {
                void this.handleRpc(body).then(response => {
                    res.writeHead(response === null ? 204 : 200, { "Content-Type": "application/json" });
                    res.end(response ?? undefined);
                });
            });
        }
        if (req.method === "POST" && path === "/event") {
            return readBody(req, body => {
                this.protocolEvents.push({ body: safeJson(body) });
                res.writeHead(204);
                res.end();
            });
        }
        if (req.method === "GET") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(this.pageHtml());
            return;
        }
        res.writeHead(404);
        res.end();
    }

    private openEventStream(res: ServerResponse): void {
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive"
        });
        res.write("retry: 1000\n\n");
        this.sseClients.add(res);
        res.on("close", () => this.sseClients.delete(res));
    }

    // The vault page. It advertises the features the test configured and relays messages to
    // this server. It holds no protocol logic of its own beyond the framing the content script expects.
    private pageHtml(): string {
        const features = JSON.stringify(this.features);
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Kee Vault</title>
</head>
<body>
<div id="keeVaultMagic_existsHere"></div>
<p>Mock Kee Vault used by the Kee end-to-end tests. Not a real password vault.</p>
<script>
(function () {
    var FEATURES = ${features};
    var toPageEvent = null;
    var pingTimer = null;
    // Set when the page is being left (see the pagehide listener below).
    var unloading = false;

    function post(path, body) {
        fetch(path, { method: "POST", body: JSON.stringify(body) }).catch(function () { });
    }

    function sendToExtension(text) {
        window.messageToKeeAddon({ message: text });
    }

    function relay(text) {
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { post("/event", { protocol: "ParseError", text: text }); return; }
        if (parsed && parsed.method) {
            fetch("/rpc", { method: "POST", body: text })
                .then(function (r) { return r.text(); })
                .then(function (response) { if (response) sendToExtension(response); })
                .catch(function (err) {
                    // A fetch that is still in flight when the page is left is aborted by the browser. That is not a
                    // relay failure: the harness navigated the page while the extension had a request open (for
                    // example a re-search after a setting changed). E2ESession.openVaultPage sets __keeMockLeaving
                    // just before it navigates; pagehide covers any other way of leaving. Other failures are reported.
                    if (unloading || window.__keeMockLeaving) return;
                    post("/event", { protocol: "RelayError", message: String(err), method: parsed.method, id: parsed.id });
                });
        } else if (parsed && parsed.protocol === "Error") {
            post("/event", parsed);
        }
    }

    window.addEventListener("pagehide", function () { unloading = true; });
    window.addEventListener("pageshow", function () { unloading = false; });

    function onToPage(e) {
        if (typeof e.detail === "string") relay(e.detail);
    }

    document.addEventListener("KeeAddonEnabled", function (e) {
        if (toPageEvent !== e.detail) {
            if (toPageEvent) document.removeEventListener(toPageEvent, onToPage);
            toPageEvent = e.detail;
            document.addEventListener(toPageEvent, onToPage);
        }
        if (!window.__keeMockEvents) {
            window.__keeMockEvents = new EventSource("/events");
            window.__keeMockEvents.onmessage = function (m) { sendToExtension(m.data); };
        }
        window.messageToKeeAddon({ features: FEATURES });
        if (!pingTimer) {
            pingTimer = setInterval(function () { window.messageToKeeAddon({ ping: true }); }, 5000);
        }
    });
})();
</script>
</body>
</html>
`;
    }
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname;
    } catch {
        return url;
    }
}

function readBody(req: IncomingMessage, done: (body: string) => void): void {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}
