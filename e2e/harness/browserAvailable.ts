import { findChrome } from "./chrome";

// Used by the test files to skip when no browser is available. Global setup already decides
// whether a missing browser is an error (E2E_REQUIRE_BROWSER=1), so this only reports presence.
export function browserAvailable(): boolean {
    return findChrome() !== null;
}
