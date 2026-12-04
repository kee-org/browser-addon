import https from "https";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { TlsMaterial } from "./tls";

// A plain HTTPS site with a few login forms for the autofill tests. It has no scripts, so the
// only JavaScript on these pages is Kee's content script.
export const LOGIN_HOST = "login.example.com";
export const LOGIN_PORT = 8444;
export const LOGIN_ORIGIN = `https://${LOGIN_HOST}:${LOGIN_PORT}`;

// HTTP Basic auth (the network auth scenarios). The only accepted login is alice / right-pass.
export const NETWORK_AUTH_REALM = "Kee test realm";
const BASIC_AUTH_PATH = "/auth/basic";
const BASIC_AUTH_RIGHT_HEADER = "Basic " + Buffer.from("alice:right-pass").toString("base64");

// A page is static markup, or a function of the query string (for the two-step pages, which echo the
// username from the first step).
type PageBody = string | ((query: URLSearchParams) => string);

const PAGES: Record<string, PageBody> = {
    // Username and password, the standard case.
    "/login": `<form id="login-form" action="/submitted" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // A password-only form (for example a second step of a sign-in flow).
    "/password-only": `<form id="password-only-form" action="/submitted" method="get">
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Continue</button>
</form>`,
    // The username field has no name or id, only a label and an autocomplete hint.
    "/label-only": `<form id="label-only-form" action="/submitted" method="get">
    <label>Account name <input type="text" autocomplete="username"></label>
    <label>Password <input type="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // A login form with a third field that the stored "Recovery code" field (.) matches by name and
    // type, so a save reconciles that field with the DOM field (see DTOV2_REMAINING_WORK.md T2.1).
    "/recovery-login": `<form id="recovery-form" action="/submitted" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <label>Recovery code <input type="password" name="recovery"></label>
    <button type="submit">Sign in</button>
</form>`,
    // A page that opens the sign-in page in a window without a toolbar, as many sites do (OAuth and
    // "Sign in with ..." flows). window.open needs the user's click, so a test clicks the button.
    "/opener": "<button id=\"open-signin\" type=\"button\" onclick=\"window.open('/login', 'signin', 'popup,width=520,height=600')\">Sign in</button>",
    // A login form inside an iframe, so that its frame id is not 0.
    "/framed-login": `<h1>Framed login</h1>
<iframe id="login-frame" src="/login" width="500" height="300"></iframe>`,
    // A two-step sign-in, as Google's is. The identifier step posts the username with a GET form to the
    // password step, which keeps it in a hidden field and has the password input.
    "/two-step/identifier": `<form id="identifier-form" action="/two-step/password" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <button type="submit">Next</button>
</form>`,
    "/two-step/password": query => `<form id="password-form" action="/submitted" method="get">
    <input type="hidden" id="hidden-user" name="user" value="${escapeHtml(query.get("user") ?? "")}">
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // The same two steps without a hidden identifier on the password step, as for sites that do not
    // keep the username in the page.
    "/two-step/identifier-plain": `<form id="identifier-form" action="/two-step/password-plain" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <button type="submit">Next</button>
</form>`,
    "/two-step/password-plain": `<form id="password-form" action="/submitted" method="get">
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // A three-step bank sign-in: customer number, then a memorable word, then the password. Each step
    // is its own page with one form, as the bank's is.
    "/three-step/customer": `<form id="customer-form" action="/three-step/memorable" method="get">
    <label>Customer number <input type="text" id="customer" name="customer"></label>
    <button type="submit">Next</button>
</form>`,
    "/three-step/memorable": `<form id="memorable-form" action="/three-step/password" method="get">
    <label>Memorable word <input type="text" id="memorable" name="memorable"></label>
    <button type="submit">Next</button>
</form>`,
    "/three-step/password": `<form id="password-form" action="/submitted" method="get">
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // The same three fields on one page, for a sign-in that asks for all of them at once.
    "/three-step/all": `<form id="all-form" action="/submitted" method="get">
    <label>Customer number <input type="text" id="customer" name="customer"></label>
    <label>Memorable word <input type="text" id="memorable" name="memorable"></label>
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // A sign-in that rejects a wrong password. The login form posts to /retry/check, which shows the
    // same form again (same ids and names) with an error, until the right password is sent.
    "/retry/login": `<form id="login-form" action="/retry/check" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    "/retry/check": query =>
        query.get("pass") === "right-pass"
            ? "<p id=\"signed-in\">Signed in</p>"
            : `<p id="error">Wrong password</p>
<form id="login-form" action="/retry/check" method="get">
    <label>Email <input type="text" id="username" name="user" autocomplete="username"></label>
    <label>Password <input type="password" id="password" name="pass" autocomplete="current-password"></label>
    <button type="submit">Sign in</button>
</form>`,
    // Where a submitted form lands.
    "/submitted": "<p id=\"submitted\">Form submitted.</p>"
};

function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function page(body: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Login test site</title></head>
<body>
${body}
</body>
</html>
`;
}

export class LoginSite {
    private server: Server | null = null;
    private hitCounts = new Map<string, number>();
    private authRequests = new Map<string, { attempts: number; usernames: string[] }>();

    constructor(private readonly tls: TlsMaterial) {}

    // How many requests the site has received for a path since the last resetHits(). Counts every
    // request, including a 404, so a test can tell how often the browser actually submitted a form.
    hits(path: string): number {
        return this.hitCounts.get(path) ?? 0;
    }

    // How many requests for a path carried an Authorization header since the last resetHits().
    authAttempts(path: string): number {
        return this.authRequests.get(path)?.attempts ?? 0;
    }

    // The usernames those requests presented, in order (only the username, never the password).
    authUsernames(path: string): string[] {
        return [...(this.authRequests.get(path)?.usernames ?? [])];
    }

    resetHits(): void {
        this.hitCounts.clear();
        this.authRequests.clear();
    }

    async start(): Promise<void> {
        this.server = https.createServer({ key: this.tls.key, cert: this.tls.cert }, (req, res) =>
            this.route(req, res)
        );
        await new Promise<void>((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(LOGIN_PORT, "127.0.0.1", () => resolve());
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
        const url = new URL(req.url ?? "/", LOGIN_ORIGIN);
        this.hitCounts.set(url.pathname, this.hits(url.pathname) + 1);
        if (req.method === "GET" && url.pathname === BASIC_AUTH_PATH) {
            this.routeBasicAuth(req, res, url.pathname);
            return;
        }
        const body = PAGES[url.pathname];
        if (req.method !== "GET" || body === undefined) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("not found");
            return;
        }
        const html = typeof body === "function" ? body(url.searchParams) : body;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(page(html));
    }

    // Basic auth: a request with an Authorization header is counted, and its username recorded. The
    // right login gets the authorised page; anything else gets a 401 challenge for the same realm.
    private routeBasicAuth(req: IncomingMessage, res: ServerResponse, path: string): void {
        const header = req.headers.authorization;
        if (header !== undefined) {
            const record = this.authRequests.get(path) ?? { attempts: 0, usernames: [] };
            this.authRequests.set(path, record);
            record.attempts += 1;
            const username = basicUsername(header);
            if (username !== null) record.usernames.push(username);
        }
        if (header === BASIC_AUTH_RIGHT_HEADER) {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(page('<p id="authorised">Authorised as alice</p>'));
            return;
        }
        res.writeHead(401, {
            "Content-Type": "text/html; charset=utf-8",
            "WWW-Authenticate": `Basic realm="${NETWORK_AUTH_REALM}"`
        });
        res.end(page('<p id="denied">Authorisation required.</p>'));
    }
}

// The username of a Basic Authorization header, or null when the header is not Basic.
function basicUsername(header: string): string | null {
    if (!header.startsWith("Basic ")) return null;
    const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    return colon < 0 ? decoded : decoded.slice(0, colon);
}
