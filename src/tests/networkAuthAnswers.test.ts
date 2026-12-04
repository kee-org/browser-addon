import { describe, expect, it } from "vitest";
import { ANSWER_MEMORY_MS, AnsweredRequests, MAX_REMEMBERED_ANSWERS } from "../background/networkAuthAnswers";

// A fake clock whose time the test moves forward by hand
function clock(start = 0) {
    let now = start;
    return { now: () => now, set: (t: number) => (now = t) };
}

describe("AnsweredRequests", () => {
    it("remembers a recorded request id", () => {
        const answers = new AnsweredRequests(clock().now);

        expect(answers.wasAnswered("r1")).toBe(false);
        answers.record("r1");
        expect(answers.wasAnswered("r1")).toBe(true);
        expect(answers.wasAnswered("r2")).toBe(false);
    });

    it("normalises numeric request ids to strings", () => {
        const answers = new AnsweredRequests(clock().now);

        answers.record(7 as any);

        expect(answers.wasAnswered("7")).toBe(true);
        expect(answers.wasAnswered(7 as any)).toBe(true);
    });

    it("forgets an answer after ANSWER_MEMORY_MS, but not before", () => {
        const c = clock(1000);
        const answers = new AnsweredRequests(c.now);
        answers.record("r1");

        c.set(1000 + ANSWER_MEMORY_MS);
        expect(answers.wasAnswered("r1")).toBe(true);

        c.set(1000 + ANSWER_MEMORY_MS + 1);
        expect(answers.wasAnswered("r1")).toBe(false);
    });

    it("drops the oldest answers when over the size cap", () => {
        const answers = new AnsweredRequests(clock().now);

        for (let i = 0; i <= MAX_REMEMBERED_ANSWERS; i++) {
            answers.record("req" + i);
        }

        expect(answers.wasAnswered("req0")).toBe(false);
        expect(answers.wasAnswered("req1")).toBe(true);
        expect(answers.wasAnswered("req" + MAX_REMEMBERED_ANSWERS)).toBe(true);
    });

    it("forgets a request id when asked", () => {
        const answers = new AnsweredRequests(clock().now);
        answers.record("r1");

        answers.forget("r1");

        expect(answers.wasAnswered("r1")).toBe(false);
    });
});
