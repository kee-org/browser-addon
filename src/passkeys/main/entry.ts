// MAIN-world entry (PASSKEYS_PLAN 13.3). An IIFE with no exports and no globals: it only installs the wrapper.
import { installWrapper } from "./wrapper";

installWrapper(globalThis as unknown as Record<string, any>);
