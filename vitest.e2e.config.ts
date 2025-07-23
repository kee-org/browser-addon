import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// End-to-end suite: drives Chrome with the extension loaded against a mock Kee Vault and a
// login site. See e2e/README.md. Kept separate from vite.config.ts (unit tests under src/).
export default defineConfig({
    test: {
        root: fileURLToPath(new URL(".", import.meta.url)),
        include: ["e2e/tests/**/*.e2e.test.ts"],
        environment: "node",
        globalSetup: ["e2e/harness/globalSetup.ts"],
        // Browser-driven tests are slow. Files run one at a time, each in its own fork, because
        // every file owns a browser and fixed ports (8087 and 8444).
        pool: "forks",
        maxWorkers: 1,
        fileParallelism: false,
        isolate: true,
        testTimeout: 60000,
        hookTimeout: 120000,
        retry: 0
    }
});
