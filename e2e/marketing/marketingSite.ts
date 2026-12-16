import https from "https";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { createTestSiteServer } from "../../testsite/server.mjs";
import type { TlsMaterial } from "../mock/tls";

// The fictional sites the marketing captures browse. They are served by the regression test site
// (testsite/server.mjs, which serves testsite/public/) over HTTPS, with the host name routed to a
// folder: https://northwind-mail.example/signin is testsite/public/marketing/northwind-mail/signin.html.
// The browser maps these hosts to 127.0.0.1 (host-resolver-rules, see marketingHostRules).
export const MARKETING_PORT = 8443;

interface SiteConfig {
    // Folder under testsite/public/ that serves this host.
    folder: string;
    // The page served for "/".
    home: string;
}

export const MARKETING_SITES: Record<string, SiteConfig> = {
    "northwind-mail.example": { folder: "/marketing/northwind-mail", home: "signin.html" },
    "fernhill-notes.example": { folder: "/marketing/fernhill-notes", home: "signup.html" }
};

export const MARKETING_HOSTS = Object.keys(MARKETING_SITES);

export function marketingHostRules(): string[] {
    return MARKETING_HOSTS.map(host => `MAP ${host} 127.0.0.1:${MARKETING_PORT}`);
}

// Maps a request on a marketing host to a file path of the test site. Form posts (the sites' forms
// use POST, which the static test site does not accept) are answered as a GET of the action page,
// so the address bar shows the page without the submitted values.
export function routeMarketingRequest(host: string, path: string): string | null {
    const site = MARKETING_SITES[host];
    if (!site) return null;
    // Paths that already name the folder (the form actions do) are used as they are.
    if (path.startsWith(`${site.folder}/`)) return path;
    let file = path === "/" ? site.home : path.replace(/^\/+/, "");
    if (!/\.[a-z0-9]+$/i.test(file)) file += ".html";
    return `${site.folder}/${file}`;
}

// The test site's own request handler (the same one testsite/server.mjs uses for its tests).
function testSiteHandler(): (req: IncomingMessage, res: ServerResponse) => void {
    const server = createTestSiteServer();
    const [handler] = server.listeners("request") as ((req: IncomingMessage, res: ServerResponse) => void)[];
    server.close();
    return handler;
}

export class MarketingSite {
    private server: Server | null = null;
    private handler = testSiteHandler();

    constructor(private readonly tls: TlsMaterial) {}

    async start(): Promise<void> {
        this.server = https.createServer({ key: this.tls.key, cert: this.tls.cert }, (req, res) =>
            this.route(req, res)
        );
        await new Promise<void>((resolve, reject) => {
            this.server!.once("error", reject);
            this.server!.listen(MARKETING_PORT, "127.0.0.1", () => resolve());
        });
    }

    async stop(): Promise<void> {
        const server = this.server;
        this.server = null;
        if (!server) return;
        await new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        });
    }

    private route(req: IncomingMessage, res: ServerResponse): void {
        const host = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
        const path = (req.url ?? "/").split("?")[0];
        const file = routeMarketingRequest(host, path);
        if (!file) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("not found");
            return;
        }
        // Discard any form body and serve the action page as a GET.
        req.resume();
        req.method = "GET";
        req.url = file;
        this.handler(req, res);
    }
}
