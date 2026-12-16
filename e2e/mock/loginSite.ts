import https from "https";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { TlsMaterial } from "./tls";

// A plain HTTPS site with a few login forms for the autofill tests. It has no scripts, so the
// only JavaScript on these pages is Kee's content script.
export const LOGIN_HOST = "login.example.com";
export const LOGIN_PORT = 8444;
export const LOGIN_ORIGIN = `https://${LOGIN_HOST}:${LOGIN_PORT}`;

const PAGES: Record<string, string> = {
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
    // Where a submitted form lands.
    "/submitted": "<p id=\"submitted\">Form submitted.</p>"
};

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

    constructor(private readonly tls: TlsMaterial) {}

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
        const path = (req.url ?? "/").split("?")[0];
        const body = PAGES[path];
        if (req.method !== "GET" || body === undefined) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("not found");
            return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(page(body));
    }
}
