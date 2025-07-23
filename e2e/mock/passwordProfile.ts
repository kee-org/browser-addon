import { WireError } from "./writeRules";

// The mock's GeneratePasswordFromProfile. The validation mirrors CustomPasswordProfile.Prepare in the
// KeePassRPC repository, so a profile the extension sends that the server would refuse is refused
// here too (and recorded as unexpected). The generator is deterministic: the same profile always
// gives the same password. It is not KeePass's generator and is only for checking the protocol.

export interface WireProfile {
    length: number;
    allowedChars: string;
    requiredCharSets?: string[] | null;
    maxConsecutiveRepeats: number;
    excludeLookAlike?: boolean;
    noRepeatingCharacters?: boolean;
}

// KeePassLib's look-alike characters (KeePass removes them when ExcludeLookAlike is set).
const LOOK_ALIKE = "O0Il1|";
const MIN_LENGTH = 1;
const MAX_LENGTH = 256;

interface NormalisedProfile {
    length: number;
    allowed: string;
    sets: string[];
    repeats: number;
    noRepeating: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function distinct(chars: Iterable<string>): string {
    return [...new Set(chars)].join("");
}

// Checks the params as the server would, and returns the normalised profile and the URL. The
// WithoutBackup variant takes the profile alone (withUrl false), and then url is undefined.
// Throws WireError with a message that never includes a password.
export function parseProfileCall(params: unknown[], withUrl = true): { profile: NormalisedProfile; url: string } {
    const expected = withUrl ? 2 : 1;
    if (params.length !== expected) {
        throw new WireError(
            withUrl ? "GeneratePasswordFromProfile takes a profile and a url" : "GeneratePasswordFromProfileWithoutBackup takes a profile"
        );
    }
    const [dto, url] = params;
    if (!isObject(dto)) throw new WireError("the profile must be an object");
    if (withUrl && typeof url !== "string") throw new WireError("url must be a string");

    const length = dto.length;
    if (!Number.isInteger(length) || (length as number) < MIN_LENGTH || (length as number) > MAX_LENGTH) {
        throw new WireError(`profile length must be an integer from ${MIN_LENGTH} to ${MAX_LENGTH}`);
    }
    const repeats = dto.maxConsecutiveRepeats;
    if (!Number.isInteger(repeats) || (repeats as number) < 0) {
        throw new WireError("maxConsecutiveRepeats must be an integer of 0 or more");
    }
    for (const flag of ["excludeLookAlike", "noRepeatingCharacters"]) {
        if (dto[flag] !== undefined && typeof dto[flag] !== "boolean") throw new WireError(`${flag} must be a boolean`);
    }
    const excludeLookAlike = dto.excludeLookAlike === true;
    const noRepeating = dto.noRepeatingCharacters === true;

    const allowedWire = dto.allowedChars;
    if (typeof allowedWire !== "string" || allowedWire.length === 0) throw new WireError("allowedChars must be a non-empty string");
    for (const ch of allowedWire) {
        const code = ch.codePointAt(0);
        if (code < 0x20 || code > 0xffff || (code >= 0xd800 && code <= 0xdfff)) {
            throw new WireError("allowedChars must contain only Basic Multilingual Plane characters and no control characters");
        }
    }
    const allowedAll = distinct(allowedWire).split("").filter(c => !excludeLookAlike || !LOOK_ALIKE.includes(c));
    if (allowedAll.length === 0) throw new WireError("allowedChars has no characters left");
    const allowed = allowedAll.join("");

    const setsWire = dto.requiredCharSets ?? [];
    if (!Array.isArray(setsWire) || setsWire.some(s => typeof s !== "string")) {
        throw new WireError("requiredCharSets must be an array of strings");
    }
    if (setsWire.length > (length as number)) {
        throw new WireError("requiredCharSets has more entries than the length");
    }
    const sets = setsWire.map((set: string, i: number) => {
        if (set.length === 0) throw new WireError(`requiredCharSets[${i}] must not be empty`);
        const kept = distinct([...set].filter(c => allowed.includes(c) && (!excludeLookAlike || !LOOK_ALIKE.includes(c))));
        if (kept.length === 0) throw new WireError(`requiredCharSets[${i}] has no allowed characters`);
        return kept;
    });

    if (noRepeating && (length as number) > allowed.length) {
        throw new WireError("noRepeatingCharacters cannot be met with this length and allowedChars");
    }
    if ((repeats as number) > 0 && allowed.length === 1 && (length as number) > (repeats as number)) {
        throw new WireError("maxConsecutiveRepeats cannot be met with one allowed character");
    }

    return {
        profile: {
            length: length as number,
            allowed,
            sets,
            repeats: repeats as number,
            noRepeating
        },
        url: url as string
    };
}

// A fixed-seed generator (mulberry32). Deterministic, so a test can compare the same call twice.
function seeded(seed: number): () => number {
    let state = seed | 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Places one character of each required set first, then fills from the allowed characters. Each
// choice starts at a random point in its list and skips characters that break the repeat limit or
// the no-repeat rule. The required sets are satisfied by construction.
export function generateFromProfile(profile: NormalisedProfile): string {
    const rnd = seeded(0x4b33);
    const out: string[] = [];

    const runEndingWith = (c: string): number => {
        let run = 0;
        for (let i = out.length - 1; i >= 0 && out[i] === c; i--) run++;
        return run;
    };
    const pick = (chars: string): string => {
        const list = [...chars];
        const start = Math.floor(rnd() * list.length);
        for (let i = 0; i < list.length; i++) {
            const c = list[(start + i) % list.length];
            if (profile.noRepeating && out.includes(c)) continue;
            if (profile.repeats > 0 && runEndingWith(c) + 1 > profile.repeats) continue;
            return c;
        }
        throw new WireError("the profile cannot be satisfied");
    };

    for (const set of profile.sets) out.push(pick(set));
    while (out.length < profile.length) out.push(pick(profile.allowed));
    return out.join("");
}
