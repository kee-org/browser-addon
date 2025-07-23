// The Kee Vault origins, the one shared list used by src/manifest.ts (content script matches),
// src/background/main.ts (programmatic injection) and src/background/passkeys (passkey script
// exclusions). Keep the order: the manifest output depends on it.
// Note: src/background/contentScriptHMR.ts and src/background/kprpcClient.ts keep their own lists.

export const KEE_VAULT_ORIGINS: readonly string[] = [
    "https://app-dev.kee.pm",
    "https://app-dev.kee.pm:8087",
    "https://app-beta.kee.pm",
    "https://app2-beta.kee.pm",
    "https://app.kee.pm",
    "https://keevault.pm"
];

// Match and glob patterns, as used by manifest exclude_globs/include_globs and excludeMatches.
export const KEE_VAULT_URL_PATTERNS: readonly string[] = KEE_VAULT_ORIGINS.map(origin => `${origin}/*`);

// Prefixes for startsWith checks on tab URLs (trailing slash, so one origin never prefixes another).
export const KEE_VAULT_URL_PREFIXES: readonly string[] = KEE_VAULT_ORIGINS.map(origin => `${origin}/`);
