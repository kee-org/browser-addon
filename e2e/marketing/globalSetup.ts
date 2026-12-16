import { mkdirSync } from "fs";
import { CERT_DIR } from "../harness/paths";
import { chromeProblem, findChrome, stageChromeBuild } from "../harness/chrome";
import { addMenuHooksToStagedBuild } from "../harness/menuHooks";
import { generateTlsMaterial } from "../mock/tls";
import { VAULT_HOST } from "../mock/keeVaultMock";
import { LOGIN_HOST } from "../mock/loginSite";
import { MARKETING_HOSTS } from "./marketingSite";

// Runs once before the marketing capture (vitest.marketing.config.ts). Checks the browser, stages the
// beta Chrome build (npm run build-chrome:beta) and writes a throwaway certificate for every host the
// capture uses. The test (addon.capture.ts) does the rest.
export default function setup(): void {
    const browser = findChrome();
    if (!browser) throw new Error(`Marketing capture: no browser found. ${chromeProblem()}`);
    console.log(`Marketing capture: using ${browser.path} (${browser.source}).`);
    const staged = stageChromeBuild();
    addMenuHooksToStagedBuild();
    mkdirSync(CERT_DIR, { recursive: true });
    generateTlsMaterial(CERT_DIR, [VAULT_HOST, LOGIN_HOST, ...MARKETING_HOSTS]);
    console.log(`Marketing capture: staged ${staged}.`);
}
