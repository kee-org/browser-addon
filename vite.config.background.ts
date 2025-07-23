import { defineConfig } from "vite";
import { sharedConfig } from "./vite.config.ts";
import { isBeta, isDev, r } from "./scripts/utils.ts";
import packageJson from "./package.json" with { type: "json" };

// bundling the content script using Vite
export default defineConfig({
  ...sharedConfig,
  define: {
    "__DEV__": isDev,
    // https://github.com/vitejs/vite/issues/9320
    // https://github.com/vitejs/vite/issues/9186
    "process.env.NODE_ENV": JSON.stringify(isDev ? "development" : "production"),
    // Only the test:e2e:build script sets VITE_KEE_E2E=1, which admits the mock event session (SI-26).
    "__KEE_E2E_PASSKEY_EVENT_SESSION__": JSON.stringify(process.env.VITE_KEE_E2E === "1")
  },
  build: {
    // FF devtools never updates sources or deployed files after extension is reloaded
    // - MUST MANUALLY RESTART DEVTOOLS EVERY TIME!
    // https://bugzilla.mozilla.org/show_bug.cgi?id=1437937 may be a problem but unsure
    watch: isDev
      ? {}
      : undefined,
    outDir: r("extension/dist/background"),
    cssCodeSplit: false,
    emptyOutDir: false,
    sourcemap: true, // (isDev || isBeta) ? "inline" : false,
    lib: {
      entry: r("src/background/main.ts"),
      name: packageJson.name,
      formats: ["es"]
    },
    rolldownOptions: {
      output: {
        entryFileNames: "index.js",
        extend: true
      }
    },
    reportCompressedSize: false,
    minify: false
  }
});
