// Back up on use: which generator method jsonrpcClient calls for each session, and when the one
// pending password is backed up. The client is built without its constructor (it would open the
// real connections), with a fake kprpcClient that records the requests.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionType } from "../common/model/SessionType";

const R2 = ["KPRPC_FEATURE_DTO_V2", "KPRPC_FEATURE_DTO_V2_R2"];
const CUSTOM = "KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE";
const PROFILE = { name: "Site rules", length: 12, allowedChars: "abc", maxConsecutiveRepeats: 0 } as any;
const URL = "https://example.com/login";
const TEN_MINUTES = 10 * 60 * 1000;

async function setup(initialFeatures: string[]) {
    vi.resetModules();
    vi.doMock("../background/KF", () => ({ kee: {} }));
    vi.doMock("../background/ConfigSyncManager", () => ({ configSyncManager: {} }));
    const { jsonrpcClient } = await import("../background/jsonrpcClient");

    let features = initialFeatures;
    const session = { features: () => features };
    // The results the fake server returns for generate calls, in order.
    const results: string[] = [];
    const request = vi.fn(async (_managers: unknown[], method: string, _params?: unknown) => {
        if (method === "BackupGeneratedPassword") return [{ resultWrapper: { result: null } }];
        return [{ sessionType: SessionType.Websocket, resultWrapper: { result: results.shift() ?? null } }];
    });

    const client: any = Object.create(jsonrpcClient.prototype);
    client.store = {
        state: { PasswordProfiles: [{ name: "Medium", sessionType: SessionType.Websocket }] }
    };
    client.kprpcClient = {
        getSessionManagerByType: () => session,
        getManagersForActiveSessions: () => [session],
        request
    };
    return {
        client,
        request,
        results,
        setFeatures: (f: string[]) => {
            features = f;
        }
    };
}

// The calls that send a method other than the generator's, i.e. the backups.
function callsTo(request: ReturnType<typeof vi.fn>, method: string) {
    return request.mock.calls.filter(c => c[1] === method);
}

describe("generatePassword with backup on use (DTO v2 R2 session)", () => {
    beforeEach(() => vi.useRealTimers());
    afterEach(() => vi.useRealTimers());

    it("calls GeneratePasswordWithoutBackup with the profile name only", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        const password = await client.generatePassword("Medium", URL);
        expect(password).toBe("pw-1");
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][1]).toBe("GeneratePasswordWithoutBackup");
        expect(request.mock.calls[0][2]).toEqual(["Medium"]);
    });

    it("calls GeneratePasswordFromProfileWithoutBackup with the profile only", async () => {
        const { client, request, results } = await setup([...R2, CUSTOM]);
        results.push("pw-2");
        const password = await client.generatePasswordFromProfile(PROFILE, URL);
        expect(password).toBe("pw-2");
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][1]).toBe("GeneratePasswordFromProfileWithoutBackup");
        expect(request.mock.calls[0][2]).toEqual([PROFILE]);
    });
});

describe("generatePassword on a session without R2", () => {
    beforeEach(() => vi.useRealTimers());
    afterEach(() => vi.useRealTimers());

    it("calls the old GeneratePassword with the profile name and url", async () => {
        const { client, request, results } = await setup([]);
        results.push("pw-1");
        expect(await client.generatePassword("Medium", URL)).toBe("pw-1");
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][1]).toBe("GeneratePassword");
        expect(request.mock.calls[0][2]).toEqual(["Medium", URL]);
    });

    it("calls the old GeneratePasswordFromProfile with the profile and url", async () => {
        const { client, request, results } = await setup([CUSTOM]);
        results.push("pw-2");
        await client.generatePasswordFromProfile(PROFILE, URL);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][1]).toBe("GeneratePasswordFromProfile");
        expect(request.mock.calls[0][2]).toEqual([PROFILE, URL]);
    });

    it("sends no BackupGeneratedPassword, even when asked to back up", async () => {
        const { client, request, results } = await setup([]);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(0);
        expect(request).toHaveBeenCalledTimes(1);
    });
});

describe("backupGeneratedPassword", () => {
    beforeEach(() => vi.useRealTimers());
    afterEach(() => vi.useRealTimers());

    it("sends BackupGeneratedPassword with the password and url to the generating session", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("pw-1");
        const backups = callsTo(request, "BackupGeneratedPassword");
        expect(backups).toHaveLength(1);
        expect(backups[0][0]).toEqual([expect.anything()]);
        expect(backups[0][2]).toEqual(["pw-1", URL]);
    });

    it("sends only once: a second call for the same password does nothing", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("pw-1");
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(1);
    });

    it("clears the pending backup before the request is sent, so overlapping calls send once", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        await Promise.all([client.backupGeneratedPassword("pw-1"), client.backupGeneratedPassword("pw-1")]);
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(1);
    });

    it("sends nothing for a password that was not generated", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("some-other-password");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(0);
        // The generated password is still pending and is backed up when it is used
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(1);
    });

    it("sends nothing for an older password once a newer one was generated", async () => {
        const { client, request, results } = await setup(R2);
        results.push("pw-1", "pw-2");
        await client.generatePassword("Medium", URL);
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(0);
        await client.backupGeneratedPassword("pw-2");
        const backups = callsTo(request, "BackupGeneratedPassword");
        expect(backups).toHaveLength(1);
        expect(backups[0][2]).toEqual(["pw-2", URL]);
    });

    it("sends nothing after a password generated without backup has been replaced by the old path", async () => {
        const { client, request, results, setFeatures } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        // The server no longer has R2 for the next generation: it backs up by itself, so pw-1 is no longer pending
        setFeatures([]);
        results.push("pw-2");
        await client.generatePassword("Medium", URL);
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(0);
    });

    it("sends nothing after the 10-minute expiry", async () => {
        vi.useFakeTimers();
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        vi.advanceTimersByTime(TEN_MINUTES);
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(0);
    });

    it("still sends just before the 10-minute expiry", async () => {
        vi.useFakeTimers();
        const { client, request, results } = await setup(R2);
        results.push("pw-1");
        await client.generatePassword("Medium", URL);
        vi.advanceTimersByTime(TEN_MINUTES - 1);
        await client.backupGeneratedPassword("pw-1");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(1);
    });

    it("restarts the expiry when a newer password replaces the pending one", async () => {
        vi.useFakeTimers();
        const { client, request, results } = await setup(R2);
        results.push("pw-1", "pw-2");
        await client.generatePassword("Medium", URL);
        vi.advanceTimersByTime(TEN_MINUTES - 1000);
        await client.generatePassword("Medium", URL);
        // The first timer must not clear the newer password
        vi.advanceTimersByTime(5000);
        await client.backupGeneratedPassword("pw-2");
        expect(callsTo(request, "BackupGeneratedPassword")).toHaveLength(1);
    });

    it("backs up a password from the site-rules generator", async () => {
        const { client, request, results } = await setup([...R2, CUSTOM]);
        results.push("site-pw");
        await client.generatePasswordFromProfile(PROFILE, URL);
        await client.backupGeneratedPassword("site-pw");
        const backups = callsTo(request, "BackupGeneratedPassword");
        expect(backups).toHaveLength(1);
        expect(backups[0][2]).toEqual(["site-pw", URL]);
    });
});
