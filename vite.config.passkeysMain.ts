import { defineConfig } from "vite";
import { isDev, r } from "./scripts/utils.ts";

// The MAIN-world passkey wrapper (PASSKEYS_PLAN 13.3). A plain IIFE: no source maps (ever), no Vue, no UnoCSS,
// no auto-import, so nothing from the rest of the extension can be pulled in. The output is checked by
// scripts/checkPasskeyMainBundle.ts (13.5).
export default defineConfig({
    define: {
        "__DEV__": false
    },
    build: {
        watch: isDev
            ? {}
            : undefined,
        outDir: r("extension/dist/passkeys"),
        cssCodeSplit: false,
        emptyOutDir: false,
        sourcemap: false,
        lib: {
            entry: r("src/passkeys/main/entry.ts"),
            // No exports, so the IIFE assigns no global; the name is required by Vite for IIFE output.
            name: "passkeysMain",
            formats: ["iife"]
        },
        rolldownOptions: {
            output: {
                entryFileNames: "main.global.js",
                extend: true,
                // Keep ES module semantics in the IIFE (see vite.config.page.ts).
                strict: true
            }
        },
        reportCompressedSize: false,
        minify: false
    }
});
