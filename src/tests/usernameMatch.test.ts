import { describe, expect, it } from "vitest";

import { pickEntryByUsername, usernameMatchStrength } from "../common/usernameMatch";

describe("usernameMatchStrength", () => {
    it("is strong for equal usernames", () => {
        expect(usernameMatchStrength("alice", "alice")).toBe("strong");
        expect(usernameMatchStrength("alice@example.com", "alice@example.com")).toBe("strong");
    });

    it("ignores case and surrounding whitespace", () => {
        expect(usernameMatchStrength("  Alice ", "alice")).toBe("strong");
        expect(usernameMatchStrength("ALICE@Example.com", " alice@example.com\n")).toBe("strong");
    });

    it("is weak when one side is the local part of an email address", () => {
        expect(usernameMatchStrength("alice", "alice@example.com")).toBe("weak");
        expect(usernameMatchStrength("alice@example.com", "alice")).toBe("weak");
        expect(usernameMatchStrength("ALICE", "Alice@Example.com")).toBe("weak");
    });

    it("is none for different usernames", () => {
        expect(usernameMatchStrength("alice", "bob")).toBe("none");
        expect(usernameMatchStrength("alice", "bob@example.com")).toBe("none");
        expect(usernameMatchStrength("alice@example.com", "alice@example.org")).toBe("none");
    });

    it("is none when both sides contain @ but differ", () => {
        expect(usernameMatchStrength("alice@example.com", "alice@other.com")).toBe("none");
    });

    it("is none when neither side contains @ and they are only similar", () => {
        expect(usernameMatchStrength("alice", "alice2")).toBe("none");
    });

    it("uses the part before the last @ as the local part", () => {
        expect(usernameMatchStrength("a", "a@b@c.com")).toBe("none");
        expect(usernameMatchStrength("a@b", "a")).toBe("weak");
        expect(usernameMatchStrength("c.com", "a@b@c.com")).toBe("none");
    });

    it("is none when both sides contain @, even if one is a local part of the other", () => {
        expect(usernameMatchStrength("a@b", "a@b@c.com")).toBe("none");
        expect(usernameMatchStrength("a@b@c.com", "a@b")).toBe("none");
    });

    it("is none when the local part is empty", () => {
        expect(usernameMatchStrength("@example.com", "example.com")).toBe("none");
        expect(usernameMatchStrength("", "@example.com")).toBe("none");
    });

    it("is none for empty, null or undefined inputs", () => {
        expect(usernameMatchStrength("", "")).toBe("none");
        expect(usernameMatchStrength("   ", "   ")).toBe("none");
        expect(usernameMatchStrength("alice", "")).toBe("none");
        expect(usernameMatchStrength("", "alice")).toBe("none");
        expect(usernameMatchStrength(null, "alice")).toBe("none");
        expect(usernameMatchStrength("alice", undefined)).toBe("none");
        expect(usernameMatchStrength(undefined, null)).toBe("none");
    });
});

describe("pickEntryByUsername", () => {
    const entry = (id: string, username: string | undefined) => ({ id, username });
    const usernameOf = (e: { id: string; username: string | undefined }) => e.username;

    it("returns one strong match", () => {
        const entries = [entry("1", "bob"), entry("2", "alice")];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({
            kind: "strong",
            entries: [entries[1]]
        });
    });

    it("returns every strong match in input order", () => {
        const entries = [entry("1", "alice"), entry("2", "bob"), entry("3", "ALICE")];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({
            kind: "strong",
            entries: [entries[0], entries[2]]
        });
    });

    it("prefers strong matches over a weak match", () => {
        const entries = [entry("1", "alice@example.com"), entry("2", "alice")];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({
            kind: "strong",
            entries: [entries[1]]
        });
    });

    it("returns a single weak match", () => {
        const entries = [entry("1", "alice@example.com"), entry("2", "bob")];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({
            kind: "weak",
            entry: entries[0]
        });
    });

    it("returns none for two weak matches", () => {
        const entries = [entry("1", "alice@example.com"), entry("2", "alice@example.org")];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({ kind: "none" });
    });

    it("returns none when nothing matches", () => {
        const entries = [entry("1", "bob"), entry("2", undefined)];
        expect(pickEntryByUsername("alice", entries, usernameOf)).toEqual({ kind: "none" });
    });

    it("returns none for an empty hint or no entries", () => {
        expect(pickEntryByUsername("", [entry("1", "")], usernameOf)).toEqual({ kind: "none" });
        expect(pickEntryByUsername("alice", [], usernameOf)).toEqual({ kind: "none" });
    });
});
