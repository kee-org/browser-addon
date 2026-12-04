// Remembers which HTTP/proxy auth requests Kee has already answered with credentials. Browsers
// call the auth listener again with the same requestId when the credentials were rejected, so
// Kee must not send them again automatically.

// How long an answer is remembered. Retries after a rejection come quickly, so this is generous.
export const ANSWER_MEMORY_MS = 10 * 60 * 1000;
// Upper bound on the number of remembered answers. The oldest are dropped first.
export const MAX_REMEMBERED_ANSWERS = 200;

export class AnsweredRequests {
    // Map keeps insertion order, so the first key is always the oldest record
    private readonly answers = new Map<string, number>();
    private readonly now: () => number;

    constructor(now: () => number = () => Date.now()) {
        this.now = now;
    }

    // Stores the requestId with the current time. Prunes expired answers and, if the store is still
    // over MAX_REMEMBERED_ANSWERS, drops the oldest.
    record(requestId: string): void {
        const key = String(requestId);
        const now = this.now();
        // Re-inserting moves the key to the end, so it counts as the newest
        this.answers.delete(key);
        this.answers.set(key, now);

        for (const [id, time] of this.answers) {
            if (now - time > ANSWER_MEMORY_MS) this.answers.delete(id);
        }
        while (this.answers.size > MAX_REMEMBERED_ANSWERS) {
            const oldest = this.answers.keys().next().value;
            this.answers.delete(oldest);
        }
    }

    wasAnswered(requestId: string): boolean {
        const key = String(requestId);
        const time = this.answers.get(key);
        if (time === undefined) return false;
        if (this.now() - time > ANSWER_MEMORY_MS) {
            this.answers.delete(key);
            return false;
        }
        return true;
    }

    forget(requestId: string): void {
        this.answers.delete(String(requestId));
    }
}
