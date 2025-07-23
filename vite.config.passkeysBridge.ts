import { defineConfig } from "vite";
import { isBeta, isDev, r } from "./scripts/utils.ts";

// The isolated-world passkey bridge (PASSKEYS_PLAN 13.3). An IIFE like the page and vault content scripts.
export default defineConfig({
    build: {
        watch: isDev
            ? {}
            : undefined,
        outDir: r("extension/dist/passkeys"),
        cssCodeSplit: false,
        emptyOutDir: false,
        sourcemap: (isDev || isBeta) ? "inline" : false,
        lib: {
            entry: r("src/passkeys/bridge/entry.ts"),
            name: "passkeysBridge",
            formats: ["iife"]
        },
        rolldownOptions: {
            output: {
                entryFileNames: "bridge.global.js",
                extend: true,
                strict: true
            }
        },
        reportCompressedSize: false,
        minify: false
    }
});
