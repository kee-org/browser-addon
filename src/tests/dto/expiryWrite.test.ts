import { describe, expect, it } from "vitest";
import { Entry } from "../../common/model/Entry";
import { FeatureFlags, KPRPC_FEATURE_ENTRY_EXPIRY_WRITE } from "../../common/FeatureFlags";
import { presetExpiryTime } from "../../common/expiry";

// The expiry write (AddEntry/UpdateEntry expiryTime) as the DTO v2 payload carries it. Keep leaves
// the member out, never is "", and a preset is its ISO string. A session without the write flag gets
// no member at all, and v1 payloads never carry one.

const R2 = "KPRPC_FEATURE_DTO_V2_R2";

function login(expiryChange?: Entry["expiryChange"]): Entry {
    return new Entry({
        title: "Bank login",
        URLs: ["https://bank.example.com/"],
        expiryChange,
        fields: []
    });
}

describe("expiry write in the DTO v2 payload", () => {
    it("keep: the member is omitted, so an update keeps the stored expiry", () => {
        const dto = Entry.toKPRPCEntryDTO2(login({ kind: "keep" }), true);
        expect(dto).not.toHaveProperty("expiryTime");
    });

    it("no change recorded at all: the member is omitted", () => {
        const dto = Entry.toKPRPCEntryDTO2(login(undefined), true);
        expect(dto).not.toHaveProperty("expiryTime");
    });

    it("never: an empty string clears the expiry", () => {
        const dto = Entry.toKPRPCEntryDTO2(login({ kind: "never" }), true);
        expect(dto.expiryTime).toBe("");
    });

    it("a preset: the ISO string of that time", () => {
        const now = Date.parse("2026-11-07T10:00:00Z");
        const dto = Entry.toKPRPCEntryDTO2(
            login({ kind: "iso", iso: presetExpiryTime("1m", now), preset: "1m" }),
            true
        );
        expect(dto.expiryTime).toBe("2026-12-07T10:00:00Z");
    });

    it("a server without the write flag: the member is omitted, even for never", () => {
        expect(Entry.toKPRPCEntryDTO2(login({ kind: "never" }), false)).not.toHaveProperty("expiryTime");
        expect(Entry.toKPRPCEntryDTO2(login({ kind: "iso", iso: "2027-01-01T00:00:00Z" }))).not.toHaveProperty(
            "expiryTime"
        );
    });

    it("refuses to send a value in the wrong form rather than sending it", () => {
        const bad = login({ kind: "iso", iso: "2027-01-01" });
        expect(() => Entry.toKPRPCEntryDTO2(bad, true)).toThrow(RangeError);
    });

    it("v1 payloads never carry an expiry, whatever the change", () => {
        const dto = Entry.toKPRPCEntryDTO(login({ kind: "never" }));
        expect((dto as unknown as Record<string, unknown>).expiryTime).toBeUndefined();
    });

    it("the change survives a JSON round trip (it is part of the replicated save state)", () => {
        const change = { kind: "iso" as const, iso: "2027-01-01T00:00:00Z", preset: "1y" as const };
        const trip = new Entry(JSON.parse(JSON.stringify(login(change))));
        expect(trip.expiryChange).toEqual(change);
        expect(Entry.toKPRPCEntryDTO2(trip, true).expiryTime).toBe("2027-01-01T00:00:00Z");
    });
});

describe("FeatureFlags.serverSupportsEntryExpiryWrite", () => {
    it("needs the flag and DTO v2 R2", () => {
        expect(FeatureFlags.serverSupportsEntryExpiryWrite([KPRPC_FEATURE_ENTRY_EXPIRY_WRITE, R2])).toBe(true);
    });

    it("is false with the flag but without R2", () => {
        expect(FeatureFlags.serverSupportsEntryExpiryWrite([KPRPC_FEATURE_ENTRY_EXPIRY_WRITE])).toBe(false);
    });

    it("is false with R2 but without the flag", () => {
        expect(FeatureFlags.serverSupportsEntryExpiryWrite([R2])).toBe(false);
    });

    it("is false for no features", () => {
        expect(FeatureFlags.serverSupportsEntryExpiryWrite([])).toBe(false);
    });

    it("is not offered by the client (it is server-advertised only)", () => {
        expect(FeatureFlags.offered).not.toContain(KPRPC_FEATURE_ENTRY_EXPIRY_WRITE);
    });
});
