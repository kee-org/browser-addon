import { normalizeUsername } from "./submittedLogin";

// How well a typed username identifies an entry's username.
// - strong: the same username once trimmed and lower-cased.
// - weak: one side is an email address and the other is its local part (e.g. "alice" and
//   "alice@example.com"). Weak matches are only used when they identify a single entry.
export function usernameMatchStrength(
    hint: string | null | undefined,
    entryUsername: string | null | undefined
): "strong" | "weak" | "none" {
    const a = normalizeUsername(hint);
    const b = normalizeUsername(entryUsername);
    if (!a || !b) return "none";
    if (a === b) return "strong";

    const aHasAt = a.includes("@");
    const bHasAt = b.includes("@");
    if (aHasAt === bHasAt) return "none";

    const [withAt, plain] = aHasAt ? [a, b] : [b, a];
    // The local part is everything before the last "@".
    const localPart = withAt.slice(0, withAt.lastIndexOf("@"));
    return localPart.length > 0 && localPart === plain ? "weak" : "none";
}

// Picks the entries a typed username identifies. Several strong matches are all returned, so the
// caller can keep them in relevance order. A weak match is returned only when it is the only one.
export function pickEntryByUsername<T>(
    hint: string,
    entries: T[],
    usernameOf: (e: T) => string | undefined
): { kind: "strong"; entries: T[] } | { kind: "weak"; entry: T } | { kind: "none" } {
    const strong: T[] = [];
    const weak: T[] = [];
    for (const entry of entries) {
        const strength = usernameMatchStrength(hint, usernameOf(entry));
        if (strength === "strong") strong.push(entry);
        else if (strength === "weak") weak.push(entry);
    }
    if (strong.length > 0) return { kind: "strong", entries: strong };
    if (weak.length === 1) return { kind: "weak", entry: weak[0] };
    return { kind: "none" };
}
