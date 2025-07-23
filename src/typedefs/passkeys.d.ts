// Compile-time define for the passkey e2e build (PASSKEYS_PLAN SI-26, 13.3). vite.config.background.ts
// replaces it with true only when VITE_KEE_E2E=1. Code must use `typeof X !== "undefined" && X` so it still
// type-checks and reads false when the define is absent (Vitest, plain tsc).
declare const __KEE_E2E_PASSKEY_EVENT_SESSION__: boolean;
