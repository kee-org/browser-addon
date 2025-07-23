// Isolated-world bridge entry (PASSKEYS_PLAN 13.3). An IIFE with no exports: it starts the bridge.
import { startBridge } from "./bridge";

startBridge(globalThis as unknown as Parameters<typeof startBridge>[0]);
