// Saves a login the user typed into the network login window, but only after the server has accepted
// it. A login is saved when one of the requests it was sent for completes with a 2xx or 3xx status.
// A rejection (401 or any other status), an error, or the browser re-raising the same request drops
// the pending save for that request. Nothing is saved for a request that never completes.
import { KeeLog } from "../common/Logger";
import { Entry } from "../common/model/Entry";
import { DEFAULT_PASSWORD_FIELD_NAME, DEFAULT_USERNAME_FIELD_NAME, Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import type { RequestWatch } from "./networkAuthRequestWatch";

// How long a pending save waits for the server to accept the login.
export const PENDING_SAVE_MS = 10 * 60 * 1000;

export interface PendingSaveLogin {
    // The challenged URL. Only its origin is stored with the entry.
    url: string;
    realm: string;
    title: string;
    username: string;
    password: string;
    dbFileName: string;
    groupUuid: string;
}

// The entry Kee saves for a login: the origin as its URL, the realm as its HTTP realm, and a username
// and a password field in that order.
function originsOf(url: string): string[] {
    try {
        return [new URL(url).origin];
    } catch {
        return [];
    }
}

export function entryForSave(login: PendingSaveLogin): Entry {
    return new Entry({
        URLs: originsOf(login.url),
        httpRealm: login.realm,
        title: login.title,
        fields: [
            new Field({
                name: DEFAULT_USERNAME_FIELD_NAME,
                type: "text",
                value: login.username,
                locators: [new Locator({ type: "text" })]
            }),
            new Field({
                name: DEFAULT_PASSWORD_FIELD_NAME,
                type: "password",
                value: login.password,
                locators: [new Locator({ type: "password" })]
            })
        ]
    });
}

interface PendingRecord {
    readonly login: PendingSaveLogin;
    readonly requestIds: Set<string>;
    cancelTimer: () => void;
    saved: boolean;
}

export class PendingSaves {
    private readonly watch: RequestWatch;
    private readonly save: (login: PendingSaveLogin) => Promise<void>;
    private readonly schedule: (ms: number, fn: () => void) => () => void;
    // Each watched request id maps to the one record (login) it belongs to.
    private readonly byRequest = new Map<string, PendingRecord>();

    constructor(
        watch: RequestWatch,
        save: (login: PendingSaveLogin) => Promise<void>,
        schedule: (ms: number, fn: () => void) => () => void
    ) {
        this.watch = watch;
        this.save = save;
        this.schedule = schedule;
    }

    // One login for several requests (merged identical challenges). The first of them to complete
    // successfully saves it, once; the others are then dropped with it.
    add(requestIds: string[], login: PendingSaveLogin): void {
        const ids = [...new Set(requestIds.map(id => String(id)))];
        if (ids.length === 0) return;
        for (const id of ids) this.discard(id);

        const record: PendingRecord = {
            login,
            requestIds: new Set(ids),
            cancelTimer: () => undefined,
            saved: false
        };
        record.cancelTimer = this.schedule(PENDING_SAVE_MS, () => this.dropRecord(record));
        for (const id of ids) {
            this.byRequest.set(id, record);
            this.watch.watch(id, {
                completed: statusCode => this.onCompleted(id, statusCode),
                error: () => this.removeId(id)
            });
        }
    }

    // Drops one request. The login goes too when no request remains for it.
    discard(requestId: string | number): void {
        this.removeId(String(requestId));
    }

    count(): number {
        return new Set(this.byRequest.values()).size;
    }

    private onCompleted(requestId: string, statusCode: number): void {
        const record = this.byRequest.get(requestId);
        if (!record || record.saved) return;
        if (statusCode >= 200 && statusCode < 400) {
            record.saved = true;
            this.dropRecord(record);
            this.saveLogin(record.login);
            return;
        }
        this.removeId(requestId);
    }

    private removeId(requestId: string): void {
        const record = this.byRequest.get(requestId);
        this.watch.unwatch(requestId);
        if (!record) return;
        this.byRequest.delete(requestId);
        record.requestIds.delete(requestId);
        if (record.requestIds.size === 0) {
            record.cancelTimer();
        }
    }

    private dropRecord(record: PendingRecord): void {
        for (const id of [...record.requestIds]) {
            this.watch.unwatch(id);
            if (this.byRequest.get(id) === record) this.byRequest.delete(id);
        }
        record.requestIds.clear();
        record.cancelTimer();
    }

    private saveLogin(login: PendingSaveLogin): void {
        try {
            Promise.resolve(this.save(login)).catch(e => KeeLog.warn("Could not save the network login", e));
        } catch (e) {
            KeeLog.warn("Could not save the network login", e);
        }
    }
}
