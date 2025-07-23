import { execFileSync } from "child_process";
import { mkdirSync, readFileSync, rmSync } from "fs";
import { join } from "path";

export interface TlsMaterial {
    key: string;
    cert: string;
}

// Creates a throwaway self-signed certificate for the mock hosts. The files are written to a
// gitignored directory and regenerated on every run, so no key material is ever committed.
// Chromium is started with --ignore-certificate-errors, so the certificate only needs to exist.
export function generateTlsMaterial(dir: string, hosts: string[]): TlsMaterial {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const keyPath = join(dir, "key.pem");
    const certPath = join(dir, "cert.pem");
    const san = [...hosts.map(h => `DNS:${h}`), "IP:127.0.0.1"].join(",");
    execFileSync(
        "openssl",
        [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            keyPath,
            "-out",
            certPath,
            "-days",
            "2",
            "-subj",
            "/CN=kee-e2e-mock",
            "-addext",
            `subjectAltName=${san}`
        ],
        { stdio: "ignore" }
    );
    return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };
}
