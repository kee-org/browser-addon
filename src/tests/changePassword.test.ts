import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    CHANGE_PASSWORD_PATH,
    createChangePasswordProber,
    FAILURE_TTL_MS,
    findChangePasswordUrl,
    hostnameForEntryUrl,
    MAX_CACHED_ORIGINS,
    NEGATIVE_PROBE_PATH,
    PROBE_TIMEOUT_MS
} from "../background/changePassword";
import { changePasswordUrlFor } from "../common/siteData";

type Reply = { status: number; url?: string } | "error" | "hang";

// Fake fetch keyed by the full requested URL. Unlisted URLs answer 404 at the same URL.
function makeFetch(table: Record<string, Reply>) {
    const fn = vi.fn(async (url: string, init: RequestInit) => {
        const reply = table[url] ?? { status: 404 };
        if (reply === "error") throw new TypeError("network down");
        if (reply === "hang") {
            return new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener("abort", () =>
                    reject(new DOMException("aborted", "AbortError"))
                );
            });
        }
        return {
            ok: reply.status >= 200 && reply.status < 300,
            status: reply.status,
            url: reply.url ?? url,
            body: null
        } as unknown as Response;
    });
    const requested = () => fn.mock.calls.map(c => c[0] as string);
    return { fn, requested };
}

const NEG = "https://example.com" + NEGATIVE_PROBE_PATH;
const WK = "https://example.com" + CHANGE_PASSWORD_PATH;
const PW_PAGE = "https://example.com/account/password";

describe("probe of /.well-known/change-password", () => {
    let t: number;
    beforeEach(() => {
        vi.useFakeTimers();
        t = 1_000_000;
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("returns the final URL when the well-known page answers 2xx after redirects", async () => {
        const { fn, requested } = makeFetch({
            [NEG]: { status: 404 },
            [WK]: { status: 200, url: PW_PAGE }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBe(PW_PAGE);
        expect(requested()).toEqual([NEG, WK]);
    });

    it("sends credential-free GET requests that do not read the body", async () => {
        const { fn } = makeFetch({ [NEG]: { status: 404 }, [WK]: { status: 404 } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        await prober.find("example.com");
        for (const call of fn.mock.calls) {
            expect(call[1]).toMatchObject({
                method: "GET",
                redirect: "follow",
                credentials: "omit",
                referrerPolicy: "no-referrer",
                cache: "no-store"
            });
        }
    });

    it("rejects when the site answers 200 to the negative probe and never requests the well-known path", async () => {
        const { fn, requested } = makeFetch({ [NEG]: { status: 200 }, [WK]: { status: 200 } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
        expect(requested()).toEqual([NEG]);
    });

    it("rejects a redirect to another site", async () => {
        const { fn } = makeFetch({
            [NEG]: { status: 404 },
            [WK]: { status: 200, url: "https://evil.example.net/pw" }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("accepts a redirect to a sibling subdomain of the same registrable domain", async () => {
        const { fn } = makeFetch({
            [NEG]: { status: 404 },
            [WK]: { status: 200, url: "https://accounts.example.com/change" }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBe("https://accounts.example.com/change");
    });

    it("rejects a redirect to http", async () => {
        const { fn } = makeFetch({
            [NEG]: { status: 404 },
            [WK]: { status: 200, url: "http://example.com/pw" }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("rejects when both probes end at the same homepage URL", async () => {
        const { fn } = makeFetch({
            [NEG]: { status: 200, url: "https://example.com/" },
            [WK]: { status: 200, url: "https://example.com/" }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("rejects when the negative probe redirects to the same URL the well-known probe ends at", async () => {
        const { fn } = makeFetch({
            [NEG]: { status: 404, url: "https://example.com/login" },
            [WK]: { status: 200, url: "https://example.com/login" }
        });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("rejects a non-2xx well-known response", async () => {
        const { fn } = makeFetch({ [NEG]: { status: 404 }, [WK]: { status: 404 } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("gives up after the timeout when the site never answers", async () => {
        const { fn } = makeFetch({ [NEG]: "hang" });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        const lookup = prober.find("example.com");
        await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
        expect(await lookup).toBeNull();
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("treats a network error as no page found", async () => {
        const { fn } = makeFetch({ [NEG]: "error" });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
    });

    it("serves a repeat lookup for a successful origin from the cache", async () => {
        const { fn } = makeFetch({ [NEG]: { status: 404 }, [WK]: { status: 200, url: PW_PAGE } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        await prober.find("example.com");
        t += 365 * 24 * 60 * 60 * 1000;
        expect(await prober.find("example.com")).toBe(PW_PAGE);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it("caches failures for 10 minutes and then probes again", async () => {
        const { fn } = makeFetch({ [NEG]: { status: 404 }, [WK]: { status: 404 } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        expect(await prober.find("example.com")).toBeNull();
        expect(fn).toHaveBeenCalledTimes(2);

        t += FAILURE_TTL_MS - 1;
        expect(await prober.find("example.com")).toBeNull();
        expect(fn).toHaveBeenCalledTimes(2);

        t += 1;
        expect(await prober.find("example.com")).toBeNull();
        expect(fn).toHaveBeenCalledTimes(4);
    });

    it("shares one set of requests between concurrent lookups for the same origin", async () => {
        const { fn } = makeFetch({ [NEG]: { status: 404 }, [WK]: { status: 200, url: PW_PAGE } });
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        const results = await Promise.all([
            prober.find("example.com"),
            prober.find("Example.com"),
            prober.find("example.com")
        ]);
        expect(results).toEqual([PW_PAGE, PW_PAGE, PW_PAGE]);
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it("bounds the cache so the oldest origin is probed again", async () => {
        const table: Record<string, Reply> = {};
        for (let i = 0; i <= MAX_CACHED_ORIGINS; i++) {
            table[`https://site${i}.example/` + NEGATIVE_PROBE_PATH.slice(1)] = { status: 404 };
        }
        const { fn } = makeFetch(table);
        const prober = createChangePasswordProber({ fetch: fn, now: () => t });
        for (let i = 0; i <= MAX_CACHED_ORIGINS; i++) {
            await prober.find(`site${i}.example`);
        }
        const callsAfterFill = fn.mock.calls.length;
        // site0 was evicted, so it is probed again. The most recent origin is still cached.
        await prober.find(`site${MAX_CACHED_ORIGINS}.example`);
        expect(fn.mock.calls.length).toBe(callsAfterFill);
        await prober.find("site0.example");
        // Two requests per probe: the negative path and the well-known path.
        expect(fn.mock.calls.length).toBe(callsAfterFill + 2);
    });

    it("accepts an IP-address origin only when the final URL has the exact same host", async () => {
        const ok = makeFetch({
            ["https://192.168.1.10" + NEGATIVE_PROBE_PATH]: { status: 404 },
            ["https://192.168.1.10" + CHANGE_PASSWORD_PATH]: {
                status: 200,
                url: "https://192.168.1.10/account/pw"
            }
        });
        expect(
            await createChangePasswordProber({ fetch: ok.fn, now: () => t }).find("192.168.1.10")
        ).toBe("https://192.168.1.10/account/pw");

        const other = makeFetch({
            ["https://192.168.1.10" + NEGATIVE_PROBE_PATH]: { status: 404 },
            ["https://192.168.1.10" + CHANGE_PASSWORD_PATH]: {
                status: 200,
                url: "https://192.168.1.11/pw"
            }
        });
        expect(
            await createChangePasswordProber({ fetch: other.fn, now: () => t }).find("192.168.1.10")
        ).toBeNull();
    });

    it("accepts localhost only when the final URL stays on localhost", async () => {
        const same = makeFetch({
            ["https://localhost" + NEGATIVE_PROBE_PATH]: { status: 404 },
            ["https://localhost" + CHANGE_PASSWORD_PATH]: {
                status: 200,
                url: "https://localhost/pw"
            }
        });
        expect(
            await createChangePasswordProber({ fetch: same.fn, now: () => t }).find("localhost")
        ).toBe("https://localhost/pw");

        const moved = makeFetch({
            ["https://localhost" + NEGATIVE_PROBE_PATH]: { status: 404 },
            ["https://localhost" + CHANGE_PASSWORD_PATH]: {
                status: 200,
                url: "https://127.0.0.1/pw"
            }
        });
        expect(
            await createChangePasswordProber({ fetch: moved.fn, now: () => t }).find("localhost")
        ).toBeNull();
    });
});

describe("findChangePasswordUrl", () => {
    it("probes the entry's host when Apple data has no URL", async () => {
        const find = vi.fn(async () => "https://example.com/pw");
        const result = await findChangePasswordUrl("https://example.com/login", { find });
        expect(result).toEqual({ changePasswordUrl: "https://example.com/pw" });
        expect(find).toHaveBeenCalledWith("example.com");
    });

    it("uses Apple data without a probe", async () => {
        const find = vi.fn(async () => null);
        const appleUrl = changePasswordUrlFor("www.11st.co.kr");
        expect(appleUrl).not.toBeNull();
        const result = await findChangePasswordUrl("https://www.11st.co.kr/member/login", { find });
        expect(result).toEqual({ changePasswordUrl: appleUrl });
        expect(find).not.toHaveBeenCalled();
    });

    it("returns no URL for entries without an http(s) URL", async () => {
        const find = vi.fn(async () => null);
        expect(await findChangePasswordUrl("javascript:alert(1)", { find })).toEqual({
            changePasswordUrl: null
        });
        expect(find).not.toHaveBeenCalled();
    });
});

describe("hostnameForEntryUrl", () => {
    it.each([
        ["https://Example.com/login", "example.com"],
        ["http://192.168.1.10:8080/", "192.168.1.10"],
        ["http://localhost:3000/", "localhost"],
        ["ftp://example.com/", null],
        ["example.com", null],
        ["", null]
    ])("%s -> %s", (url, expected) => {
        expect(hostnameForEntryUrl(url)).toBe(expected);
    });
});
