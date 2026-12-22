// The sign-in flow's record of the entry Kee filled, as automatic upgrades (F4) read it: recent, for the same site only.
import { describe, expect, it } from "vitest";
import { SignInFlowTracker } from "../../background/signInFlow";

const FIVE_MIN = 5 * 60 * 1000;
const PAGE = "https://login.example.com/signin";
const ENTRY = { uuid: "11111111111111111111111111111111", dbFileName: "/db/a.kdbx" };

describe("F4: SignInFlowTracker.filledEntryFor", () => {
    function tracker() {
        const clock = { now: 1_000_000 };
        const flows = new SignInFlowTracker(() => clock.now);
        return { flows, clock };
    }

    it("returns the entry Kee filled for the same site, within five minutes of the fill", () => {
        const { flows, clock } = tracker();
        flows.entryFilled(7, PAGE, ENTRY, "filled");
        clock.now += FIVE_MIN;
        expect(flows.filledEntryFor(7, "https://login.example.com/", FIVE_MIN)).toEqual(ENTRY);
    });

    it("is undefined once the fill is older than the window", () => {
        const { flows, clock } = tracker();
        flows.entryFilled(7, PAGE, ENTRY, "filled");
        clock.now += FIVE_MIN + 1;
        expect(flows.filledEntryFor(7, PAGE, FIVE_MIN)).toBeUndefined();
    });

    it("is undefined for another site, and for another tab", () => {
        const { flows } = tracker();
        flows.entryFilled(7, PAGE, ENTRY, "filled");
        expect(flows.filledEntryFor(7, "https://evil.example.net/", FIVE_MIN)).toBeUndefined();
        expect(flows.filledEntryFor(8, PAGE, FIVE_MIN)).toBeUndefined();
    });

    it("an entry the user chose counts as filled too, and a later Kee fill does not replace it", () => {
        const { flows, clock } = tracker();
        const chosen = { uuid: "22222222222222222222222222222222", dbFileName: "/db/b.kdbx" };
        flows.entryFilled(7, PAGE, chosen, "chosen");
        clock.now += 1000;
        flows.entryFilled(7, PAGE, ENTRY, "filled");
        expect(flows.filledEntryFor(7, PAGE, FIVE_MIN)).toEqual(chosen);
    });

    it("is undefined when Kee has filled nothing in the tab", () => {
        const { flows } = tracker();
        expect(flows.filledEntryFor(7, PAGE, FIVE_MIN)).toBeUndefined();
    });
});
