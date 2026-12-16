import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Marketing captures: real headed browser with the beta extension, for the store images. Not part of
// the e2e suite (npm run test:e2e). Run with npm run marketing:capture (it starts a private X server).
// See e2e/marketing/README.md.
export default defineConfig({
    test: {
        root: fileURLToPath(new URL(".", import.meta.url)),
        include: ["e2e/marketing/**/*.capture.ts"],
        environment: "node",
        globalSetup: ["e2e/marketing/globalSetup.ts"],
        pool: "forks",
        maxWorkers: 1,
        fileParallelism: false,
        isolate: true,
        testTimeout: 180000,
        hookTimeout: 180000,
        retry: 0
    }
});
