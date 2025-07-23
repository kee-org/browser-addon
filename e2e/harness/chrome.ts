import { accessSync, constants, cpSync, existsSync, readFileSync, rmSync, statSync } from "fs";
import { delimiter, isAbsolute, join } from "path";
import { BUILD_DIR, STAGED_EXTENSION_DIR } from "./paths";

// Names looked up on PATH, in order, when CHROME_PATH is not set.
const CHROME_NAMES = [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "/snap/bin/chromium"
];

function isExecutableFile(path: string): boolean {
    try {
        if (!statSync(path).isFile()) return false;
        accessSync(path, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

export interface ChromeLocation {
    path: string;
    source: string;
}

// Finds a Chromium-family browser. CHROME_PATH wins when it names an executable. A CHROME_PATH
// that is not executable counts as "not found", and chromeProblem() explains why.
export function findChrome(env: NodeJS.ProcessEnv = process.env): ChromeLocation | null {
    const explicit = env.CHROME_PATH?.trim();
    if (explicit) {
        return isExecutableFile(explicit) ? { path: explicit, source: "CHROME_PATH" } : null;
    }
    const pathDirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
    for (const name of CHROME_NAMES) {
        if (isAbsolute(name)) {
            if (isExecutableFile(name)) return { path: name, source: "well-known location" };
            continue;
        }
        for (const dir of pathDirs) {
            const candidate = join(dir, name);
            if (isExecutableFile(candidate)) return { path: candidate, source: `PATH (${name})` };
        }
    }
    return null;
}

// Explains a missing browser for the skip message, mentioning CHROME_PATH when it is the problem.
export function chromeProblem(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.CHROME_PATH?.trim();
    if (explicit && !isExecutableFile(explicit)) {
        return `CHROME_PATH is set to "${explicit}", which is not an executable file.`;
    }
    return "Install Chromium, or set CHROME_PATH to the browser executable.";
}

// Checks that BUILD_DIR holds a Chrome build of the extension. Throws an actionable error.
export function verifyChromeBuild(dir: string = BUILD_DIR): void {
    const manifestPath = join(dir, "manifest.json");
    const fix = 'Run "npm run build-chrome:beta" (or "npm run test:e2e:build") first.';
    if (!existsSync(manifestPath)) {
        throw new Error(`No extension build found: ${manifestPath} does not exist. ${fix}`);
    }
    let manifest: any;
    try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (e) {
        throw new Error(`${manifestPath} is not valid JSON (${(e as Error).message}). ${fix}`, { cause: e });
    }
    if (manifest.background?.scripts || !manifest.background?.service_worker) {
        throw new Error(
            `${manifestPath} is not a Chrome build (Chrome needs background.service_worker, and this ` +
                `build has ${manifest.background?.scripts ? "background.scripts" : "no service_worker"}). ` +
                `The e2e suite needs the Chrome build. ${fix}`
        );
    }
}

// Copies the build to the staging directory so that a snap-packaged browser can read it.
export function stageChromeBuild(): string {
    verifyChromeBuild(BUILD_DIR);
    rmSync(STAGED_EXTENSION_DIR, { recursive: true, force: true });
    cpSync(BUILD_DIR, STAGED_EXTENSION_DIR, { recursive: true });
    return STAGED_EXTENSION_DIR;
}
