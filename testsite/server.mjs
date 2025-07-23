/* global process, console */
// Static server for the Kee regression test site. No dependencies, no build step.
//
//   node testsite/server.mjs            serves http://127.0.0.1:8080/ (or $PORT)
//
// It is also imported by the end-to-end suite (e2e/harness/testSite.ts), which calls
// createTestSiteServer({ port: 0 }) and reads the port it was given.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = resolve(HERE, "public");
export const DEFAULT_PORT = 8080;
// 127.0.0.1 on purpose: Kee treats "localhost" as having no registrable domain, so entries for
// it would not behave like entries for a real site. See testsite/README.md.
export const HOST = "127.0.0.1";

const CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon"
};

// Resolves a request path to a file inside PUBLIC_DIR, or null if it is not a file there.
export async function resolveFile(urlPath) {
    let decoded;
    try {
        decoded = decodeURIComponent(urlPath.split("?")[0]);
    } catch {
        return null;
    }
    let relative = decoded.replace(/^\/+/, "");
    if (relative === "" || relative.endsWith("/")) relative += "index.html";
    const file = normalize(join(PUBLIC_DIR, relative));
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) return null;
    try {
        const info = await stat(file);
        if (info.isDirectory()) return null;
    } catch {
        return null;
    }
    return file;
}

export function createTestSiteServer() {
    return createServer(async (req, res) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405, { "Content-Type": "text/plain", Allow: "GET, HEAD" });
            res.end("method not allowed");
            return;
        }
        if (req.url?.split("?")[0] === "/favicon.ico") {
            res.writeHead(204);
            res.end();
            return;
        }
        const file = await resolveFile(req.url ?? "/");
        if (!file) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("not found");
            return;
        }
        const body = await readFile(file);
        res.writeHead(200, {
            "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
            "Cache-Control": "no-store"
        });
        res.end(req.method === "HEAD" ? undefined : body);
    });
}

// Starts the server on HOST and resolves with { server, origin, port }.
export function listen(port = DEFAULT_PORT) {
    const server = createTestSiteServer();
    return new Promise((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(port, HOST, () => {
            const actual = server.address().port;
            resolvePromise({ server, port: actual, origin: `http://${HOST}:${actual}` });
        });
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const raw = process.env.PORT;
    const port = raw === undefined || raw === "" ? DEFAULT_PORT : Number(raw);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        console.error(`PORT must be a port number, got "${raw}".`);
        process.exit(1);
    }
    listen(port).then(
        ({ origin }) => console.log(`Kee test site listening on ${origin}/ (Ctrl+C to stop)`),
        err => {
            console.error(`Could not listen on ${HOST}:${port}: ${err.message}`);
            process.exit(1);
        }
    );
}
