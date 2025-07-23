import { resolve } from "path";
import { fileURLToPath } from "url";

// Repository root (this file lives in e2e/harness/).
export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// Output of `npm run build-chrome:beta` (or any other build). The tests never modify it.
export const BUILD_DIR = resolve(REPO_ROOT, "extension");

// Gitignored scratch space (.testing-web-ext-* is in .gitignore). Snap-packaged Chromium cannot
// read /tmp, so the extension is copied here before it is loaded.
export const STAGE_DIR = resolve(REPO_ROOT, ".testing-web-ext-e2e");
export const STAGED_EXTENSION_DIR = resolve(STAGE_DIR, "extension");
export const CERT_DIR = resolve(STAGE_DIR, "certs");
export const PROFILES_DIR = resolve(STAGE_DIR, "profiles");
