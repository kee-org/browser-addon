import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

// The Kee tutorial (static Hugo output, the `public/` folder of tutorial-kee-pm). It is not part of
// this repository, so the tests that use it skip when the folder is missing. TUTORIAL_SITE_DIR
// overrides the default location.
export const DEFAULT_TUTORIAL_SITE_DIR = "/home/luckyrat/dev/tutorial-kee-pm/public";

// The folder to serve, or null when it has no index.html (the tutorial tests then skip).
export function tutorialSiteDir(): string | null {
    const dir = resolve(process.env.TUTORIAL_SITE_DIR || DEFAULT_TUTORIAL_SITE_DIR);
    return existsSync(join(dir, "index.html")) ? dir : null;
}

export interface TutorialSiteHandle {
    // For example http://127.0.0.1:41235. Entries use this origin.
    origin: string;
    close(): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2"
};

// Maps a request path to a file under dir. Directories serve their index.html, so both /step3 and
// /step3/ work (the tutorial's forms post to paths without a trailing slash).
async function resolveFile(dir: string, urlPath: string): Promise<string | null> {
    let decoded: string;
    try {
        decoded = decodeURIComponent(urlPath.split("?")[0]);
    } catch {
        return null;
    }
    let relative = decoded.replace(/^\/+/, "");
    if (relative === "" || relative.endsWith("/")) relative += "index.html";
    let file = normalize(join(dir, relative));
    if (file !== dir && !file.startsWith(dir + sep)) return null;
    try {
        if ((await stat(file)).isDirectory()) file = join(file, "index.html");
        await stat(file);
    } catch {
        return null;
    }
    return file;
}

// Serves dir on 127.0.0.1 with a free port. Plain HTTP, like testsite/server.mjs, so Kee's
// https-entry guard does not apply. The tutorial's external script (Transifex) is not served; the
// page does not need it to show its forms.
export async function startTutorialSite(dir: string): Promise<TutorialSiteHandle> {
    const server: Server = createServer(async (req, res) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405, { Allow: "GET, HEAD" });
            res.end();
            return;
        }
        const file = await resolveFile(dir, req.url ?? "/");
        if (!file) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("not found");
            return;
        }
        res.writeHead(200, {
            "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
            "Cache-Control": "no-store"
        });
        res.end(req.method === "HEAD" ? undefined : await readFile(file));
    });
    await new Promise<void>((done, fail) => {
        server.once("error", fail);
        server.listen(0, "127.0.0.1", () => done());
    });
    const { port } = server.address() as AddressInfo;
    return {
        origin: `http://127.0.0.1:${port}`,
        close: () =>
            new Promise<void>(done => {
                server.close(() => done());
                server.closeAllConnections();
            })
    };
}
