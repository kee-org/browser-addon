import { siteKey } from "../common/sameSite";
import { KeeLog } from "../common/Logger";
import type {
    FlowEntryOrigin,
    FlowEntryRef,
    FlowHint,
    FlowUsernameOrigin,
    LocatorSummary,
    StepRole
} from "../common/signInFlowTypes";

export const SIGN_IN_FLOW_IDLE_MS = 10 * 60_000;
export const SIGN_IN_FLOW_MAX_AGE_MS = 30 * 60_000;
export const SIGN_IN_FLOW_COMPLETED_GRACE_MS = 60_000;
export const SIGN_IN_FLOW_MAX_STEPS = 8;
export const AUTO_SUBMIT_REPEAT_WINDOW_MS = 2 * 60_000;
export const MAX_AUTO_SUBMITS_PER_FLOW = 3;

// Hook for related-domain support. Nothing is related until an explicit allow-list exists.
export function relatedSites(a: string, b: string): boolean {
    return false;
}

export interface StepRecord {
    site: string;
    url: string;
    formSignature: string;
    roles: StepRole[];
    filledEntry?: FlowEntryRef;
    autoSubmitted: boolean;
    at: number;
}

export interface SignInFlow {
    site: string;
    sites: string[];
    startedAt: number;
    updatedAt: number;
    // `at` is when the entry was filled or chosen (F4 uses it to limit how long an upgrade may use the entry).
    entry?: FlowEntryRef & { origin: FlowEntryOrigin; site: string; at?: number };
    username?: {
        value: string;
        origin: FlowUsernameOrigin;
        site: string;
        step: number;
        locator?: LocatorSummary;
    };
    steps: StepRecord[];
    stepCount: number;
    autoSubmitCount: number;
    completedAt?: number;
}

export interface UsernameStepInput {
    value: string;
    origin: FlowUsernameOrigin;
    locator?: LocatorSummary;
}

export interface StepInput {
    url: string;
    formSignature: string;
    roles: StepRole[];
    filledEntry?: FlowEntryRef;
    autoSubmitted: boolean;
}

// Mirror of the in-memory flows, keyed by tab id as a string, so that a service-worker restart
// does not lose a sign-in that is in progress.
export interface SignInFlowStore {
    load(): Promise<Record<string, SignInFlow> | undefined>;
    save(flows: Record<string, SignInFlow>): Promise<void>;
}

interface TrackerOptions {
    idleMs?: number;
    maxAgeMs?: number;
    graceMs?: number;
    store?: SignInFlowStore;
}

// Keeps the record of one sign-in attempt per tab. The record holds identifiers only, never a
// password or other field value, and is never sent to a port or stored in KeeState.
export class SignInFlowTracker {
    private readonly flows = new Map<number, SignInFlow>();
    private readonly now: () => number;
    private readonly idleMs: number;
    private readonly maxAgeMs: number;
    private readonly graceMs: number;
    private readonly store?: SignInFlowStore;
    // Writes wait until the stored flows have been loaded, so that an early write cannot replace
    // them with a map that does not include them yet. The write that was held back is made once
    // the load finishes.
    private loaded: boolean;
    private writeHeldBack = false;
    private restoring?: Promise<void>;
    private saveQueued = false;

    constructor(now: () => number, opts: TrackerOptions = {}) {
        this.now = now;
        this.idleMs = opts.idleMs ?? SIGN_IN_FLOW_IDLE_MS;
        this.maxAgeMs = opts.maxAgeMs ?? SIGN_IN_FLOW_MAX_AGE_MS;
        this.graceMs = opts.graceMs ?? SIGN_IN_FLOW_COMPLETED_GRACE_MS;
        this.store = opts.store;
        this.loaded = this.store === undefined;
    }

    // Loads the stored flows once. Flows that are still fresh and that have no in-memory flow
    // yet are put in the map. Never rejects: a failed load is logged and the tracker carries on.
    restore(): Promise<void> {
        if (!this.restoring) this.restoring = this.loadStored();
        return this.restoring;
    }

    private async loadStored(): Promise<void> {
        try {
            const stored = this.store ? await this.store.load() : undefined;
            for (const [key, value] of Object.entries(stored ?? {})) {
                const tabId = Number(key);
                if (!Number.isInteger(tabId) || this.flows.has(tabId)) continue;
                if (!isStoredFlow(value)) continue;
                const flow: SignInFlow = { ...value, steps: value.steps.filter(isStoredStep) };
                if (this.isFresh(flow)) this.flows.set(tabId, flow);
            }
        } catch (e) {
            KeeLog.warn("Could not restore sign-in flows", e);
        } finally {
            this.loaded = true;
            if (this.writeHeldBack) {
                this.writeHeldBack = false;
                this.persist();
            }
        }
    }

    entryFilled(
        tabId: number,
        frameUrl: string,
        entry: FlowEntryRef,
        origin: FlowEntryOrigin
    ): void {
        const key = siteKey(frameUrl);
        if (!key) return;
        const flow = this.continuingFlow(tabId, key, entry) ?? this.startFlow(tabId, key);
        this.touch(flow, key);

        // Kee's automatic fill must not displace the entry the user picked in this sign-in.
        if (flow.entry?.origin === "chosen" && origin === "filled") return;
        flow.entry = { uuid: entry.uuid, dbFileName: entry.dbFileName, origin, site: key, at: this.now() };
    }

    stepSubmitted(
        tabId: number,
        frameUrl: string,
        step: StepInput,
        username?: UsernameStepInput
    ): void {
        const key = siteKey(frameUrl);
        if (!key) return;
        const flow = this.continuingFlow(tabId, key) ?? this.startFlow(tabId, key);
        const t = this.now();
        this.touch(flow, key);

        flow.stepCount++;
        const record: StepRecord = {
            site: key,
            url: stripUrl(step.url),
            formSignature: step.formSignature,
            roles: [...step.roles],
            autoSubmitted: step.autoSubmitted,
            at: t,
            ...(step.filledEntry && {
                filledEntry: {
                    uuid: step.filledEntry.uuid,
                    dbFileName: step.filledEntry.dbFileName
                }
            })
        };
        flow.steps.push(record);
        if (flow.steps.length > SIGN_IN_FLOW_MAX_STEPS) {
            flow.steps.splice(0, flow.steps.length - SIGN_IN_FLOW_MAX_STEPS);
        }
        if (step.autoSubmitted) flow.autoSubmitCount++;

        if (username && username.value.trim().length > 0) {
            flow.username = {
                value: username.value,
                origin: username.origin,
                site: key,
                step: flow.stepCount,
                ...(username.locator && { locator: username.locator })
            };
            // The user typed over Kee's choice, so the typed username is the better signal now.
            if (username.origin === "typed") delete flow.entry;
        }
    }

    hintFor(tabId: number, frameUrl: string): FlowHint | undefined {
        const key = siteKey(frameUrl);
        if (!key) return undefined;
        const flow = this.freshFlow(tabId);
        if (!flow || !flow.sites.some(s => sitesMatch(s, key))) return undefined;

        const t = this.now();
        const hint: FlowHint = {
            expectedStep: flow.stepCount + 1,
            priorAutoSubmits: flow.steps
                .filter(s => s.autoSubmitted && t - s.at <= AUTO_SUBMIT_REPEAT_WINDOW_MS)
                .map(s => ({ formSignature: s.formSignature, at: s.at })),
            autoSubmitLimitReached: flow.autoSubmitCount >= MAX_AUTO_SUBMITS_PER_FLOW
        };
        if (flow.entry) {
            hint.entry = {
                uuid: flow.entry.uuid,
                dbFileName: flow.entry.dbFileName,
                origin: flow.entry.origin
            };
        }
        if (flow.username && sitesMatch(flow.username.site, key)) {
            hint.username = flow.username.value;
        }
        return hint;
    }

    usernameFor(
        tabId: number,
        frameUrl: string
    ): { value: string; step: number; site: string; locator?: LocatorSummary } | undefined {
        const key = siteKey(frameUrl);
        if (!key) return undefined;
        const flow = this.freshFlow(tabId);
        if (!flow?.username || !sitesMatch(flow.username.site, key)) return undefined;
        const { value, step, site, locator } = flow.username;
        return { value, step, site, ...(locator && { locator }) };
    }

    // The entry Kee filled (or the user chose) in this tab's sign-in, if it was recorded within `withinMs` and its site
    // is the frame's site. Automatic upgrades (F4) read it; the record is not changed. Undefined when there is none.
    filledEntryFor(tabId: number, frameUrl: string, withinMs: number): FlowEntryRef | undefined {
        const key = siteKey(frameUrl);
        if (!key) return undefined;
        const entry = this.freshFlow(tabId)?.entry;
        if (!entry || typeof entry.at !== "number") return undefined;
        if (this.now() - entry.at > withinMs || !sitesMatch(entry.site, key)) return undefined;
        return { uuid: entry.uuid, dbFileName: entry.dbFileName };
    }

    completed(tabId: number): void {
        const flow = this.freshFlow(tabId);
        if (!flow) return;
        flow.completedAt = this.now();
        this.persist();
    }

    forget(tabId: number): void {
        this.flows.delete(tabId);
        this.persist();
    }

    tabClosed(tabId: number): void {
        this.flows.delete(tabId);
        this.persist();
    }

    clearAll(): void {
        this.flows.clear();
        this.persist();
    }

    // The tab's flow if it is still fresh. Callers must treat it as read-only.
    flowFor(tabId: number): SignInFlow | undefined {
        return this.freshFlow(tabId);
    }

    // Returns the tab's flow only if it is still fresh. A stale flow is discarded here.
    private freshFlow(tabId: number): SignInFlow | undefined {
        const flow = this.flows.get(tabId);
        if (!flow) return undefined;
        if (!this.isFresh(flow)) {
            this.flows.delete(tabId);
            this.persist();
            return undefined;
        }
        return flow;
    }

    private isFresh(flow: SignInFlow): boolean {
        const t = this.now();
        return (
            t - flow.updatedAt <= this.idleMs &&
            t - flow.startedAt <= this.maxAgeMs &&
            (flow.completedAt === undefined || t - flow.completedAt <= this.graceMs)
        );
    }

    // Schedules one write of the whole map. Mutations in the same turn share that write.
    private persist(): void {
        if (!this.store) return;
        if (!this.loaded) {
            this.writeHeldBack = true;
            return;
        }
        if (this.saveQueued) return;
        this.saveQueued = true;
        queueMicrotask(() => this.flush());
    }

    private flush(): void {
        this.saveQueued = false;
        if (!this.store) return;
        const snapshot: Record<string, SignInFlow> = {};
        for (const [tabId, flow] of this.flows) snapshot[String(tabId)] = flow;
        try {
            this.store.save(snapshot).catch(e => KeeLog.debug("Saving sign-in flows failed: " + errorText(e)));
        } catch (e) {
            KeeLog.debug("Saving sign-in flows failed: " + errorText(e));
        }
    }

    private continuingFlow(
        tabId: number,
        key: string,
        entry?: FlowEntryRef
    ): SignInFlow | undefined {
        const flow = this.freshFlow(tabId);
        if (!flow) return undefined;
        if (flow.sites.some(s => sitesMatch(s, key))) return flow;
        const entryMatches =
            entry !== undefined &&
            flow.entry?.uuid === entry.uuid &&
            flow.entry?.dbFileName === entry.dbFileName;
        return entryMatches ? flow : undefined;
    }

    private startFlow(tabId: number, key: string): SignInFlow {
        const t = this.now();
        const flow: SignInFlow = {
            site: key,
            sites: [key],
            startedAt: t,
            updatedAt: t,
            steps: [],
            stepCount: 0,
            autoSubmitCount: 0
        };
        this.flows.set(tabId, flow);
        KeeLog.debug("Sign-in flow started for site " + key);
        return flow;
    }

    private touch(flow: SignInFlow, key: string): void {
        flow.updatedAt = this.now();
        if (!flow.sites.includes(key)) flow.sites.push(key);
        this.persist();
    }
}

function isStoredFlow(value: unknown): value is SignInFlow {
    if (!value || typeof value !== "object") return false;
    const f = value as Partial<SignInFlow>;
    return (
        typeof f.startedAt === "number" &&
        typeof f.updatedAt === "number" &&
        typeof f.site === "string" &&
        Array.isArray(f.sites) &&
        f.sites.every(s => typeof s === "string") &&
        Array.isArray(f.steps) &&
        typeof f.stepCount === "number" &&
        typeof f.autoSubmitCount === "number"
    );
}

function isStoredStep(value: unknown): value is StepRecord {
    return (
        !!value &&
        typeof value === "object" &&
        typeof (value as StepRecord).at === "number" &&
        Array.isArray((value as StepRecord).roles)
    );
}

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

function sitesMatch(flowSite: string, key: string): boolean {
    return flowSite === key || relatedSites(key, flowSite);
}

// Keeps origin and path only. Query strings can carry tokens and fragments can carry state.
function stripUrl(url: string): string {
    try {
        const parsed = new URL(url);
        return parsed.origin + parsed.pathname;
    } catch (e) {
        return "";
    }
}

// Returns a copy of the hint with its entry removed unless that entry is in `entries`. Pages
// only receive entries that the background offered, so this keeps the hint consistent with them.
// Identifies an entry across the lists the background sends to a frame.
export function entryKey(uuid: string, dbFileName: string): string {
    return uuid + "|" + dbFileName;
}

export function hintForEntries(
    hint: FlowHint | undefined,
    entries: { uuid: string; database?: { fileName: string } }[] | undefined
): FlowHint | undefined {
    if (!hint) return undefined;
    const copy: FlowHint = {
        ...hint,
        priorAutoSubmits: hint.priorAutoSubmits.map(p => ({ ...p }))
    };
    if (copy.entry) {
        const wanted = copy.entry;
        const present = (entries ?? []).some(
            e => e.uuid === wanted.uuid && e.database?.fileName === wanted.dbFileName
        );
        if (!present) delete copy.entry;
    }
    return copy;
}

// The flow holds the username the user typed or Kee filled, so it is kept only in
// chrome.storage.session. That area is memory-backed, cleared when the browser closes, and not
// readable by content scripts unless the access level is changed, which Kee does not do. Kee
// already keeps the same username in memory in this background, so this adds no new exposure.
const SESSION_FLOWS_KEY = "signInFlows";
const sessionStore: SignInFlowStore = {
    async load() {
        if (!chrome.storage?.session) return undefined;
        const items = await chrome.storage.session.get(SESSION_FLOWS_KEY);
        return items?.[SESSION_FLOWS_KEY] as Record<string, SignInFlow> | undefined;
    },
    async save(flows) {
        if (!chrome.storage?.session) return;
        await chrome.storage.session.set({ [SESSION_FLOWS_KEY]: flows });
    }
};

export const signInFlow = new SignInFlowTracker(() => Date.now(), { store: sessionStore });
