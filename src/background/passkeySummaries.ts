// Copies of data for the places that must not see a passkey summary (F5). A summary holds a credential id,
// which only the toolbar popup needs. Kept apart from pageState.ts, which must not mention passkeys (see
// src/tests/passkeys/pageIsolation.test.ts).

// A copy of a value (JSON-ready data) with every `passkey` member removed, at any depth. The value itself is
// not changed. Used for the entries a page is given, and for the state and mutations sent to the Kee Vault page.
export function withoutPasskeySummaries<T>(value: T): T {
    return JSON.parse(JSON.stringify(value), (key, v) => (key === "passkey" ? undefined : v));
}
