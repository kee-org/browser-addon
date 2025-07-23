import { listen } from "../../testsite/server.mjs";

export interface TestSiteHandle {
    // The site's origin, for example http://127.0.0.1:41235. Entries use this origin.
    origin: string;
    close(): Promise<void>;
}

// Starts testsite/server.mjs on a free port of 127.0.0.1 (port 0 lets the OS choose). The test
// site is plain HTTP on purpose: Kee's https-entry guard is not what these scenarios exercise.
export async function startTestSite(): Promise<TestSiteHandle> {
    const { server, origin } = await listen(0);
    return {
        origin,
        close: () =>
            new Promise<void>(resolve => {
                server.close(() => resolve());
                server.closeAllConnections();
            })
    };
}
