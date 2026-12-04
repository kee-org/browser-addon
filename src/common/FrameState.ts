import { Entry } from "./model/Entry";

export class FrameState {
    entries: Entry[] = [];
    url: string;
    // The entries last sent to this frame; FrameState is background-only and never posted.
    offeredEntryKeys: Set<string> = new Set<string>();
}
