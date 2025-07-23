import { CERT_DIR, BUILD_DIR } from "./paths";
import { chromeProblem, findChrome, stageChromeBuild } from "./chrome";
import { generateTlsMaterial } from "../mock/tls";
import { VAULT_HOST } from "../mock/keeVaultMock";
import { LOGIN_HOST } from "../mock/loginSite";
import { addMenuHooksToStagedBuild } from "./menuHooks";

// Runs once before the e2e test files (see vitest.e2e.config.ts).
//  - No browser found: prints how to fix it and returns. The test files skip themselves, so the
//    run exits 0. With E2E_REQUIRE_BROWSER=1 it fails instead.
//  - Browser found: checks the build, stages a copy of it, and writes a throwaway certificate.
export default function setup(): void {
    const chrome = findChrome();
    if (!chrome) {
        const message = `E2E: no Chrome or Chromium found, so the end-to-end suite is skipped. ${chromeProblem()}`;
        if (process.env.E2E_REQUIRE_BROWSER === "1") {
            throw new Error(`E2E: no Chrome or Chromium found and E2E_REQUIRE_BROWSER=1, so the suite cannot run. ${chromeProblem()}`);
        }
        console.warn(message);
        return;
    }
    console.log(`E2E: using ${chrome.path} (${chrome.source}).`);
    const staged = stageChromeBuild();
    console.log(`E2E: staged the Chrome build from ${BUILD_DIR} to ${staged}.`);
    addMenuHooksToStagedBuild();
    generateTlsMaterial(CERT_DIR, [VAULT_HOST, LOGIN_HOST]);
}
