import { kprpcClient } from "./kprpcClient";
import { EventSessionManager } from "./EventSession";
import type { VaultMessage } from "../common/VaultMessage";
import { SessionType } from "../common/SessionType";
import { PasswordProfile } from "../common/model/PasswordProfile";
import { KeeLog } from "../common/Logger";
import type { Group } from "../common/model/Group";
import type { EntrySummary } from "../common/model/EntrySummary";
import { configManager } from "../common/ConfigManager";
import { Config } from "../common/config";
import { WebsocketSessionManager } from "./WebsocketSession";
import { CustomPasswordProfile, DatabaseAndIconsDto2, DatabaseDto, DatabaseDto2, EntryDto, EntryDto2 } from "../common/model/KPRPCDTOs";
import {
    FeatureFlags,
    KPRPC_FEATURE_DTO_V2_R2,
    KPRPC_FEATURE_ENTRY_URL_REPLACEMENT,
    serverAdvertises
} from "../common/FeatureFlags";
import { passkeySessionAdmitted } from "./passkeys/sessionGating";
import { refreshPasskeyCapabilities } from "./passkeys/capabilities";
import { Database } from "../common/model/Database";
import { Entry } from "../common/model/Entry";
import { DatabaseSummary } from "../common/model/DatabaseSummary";
import type { IconResolver } from "../common/model/Icon";
import BackgroundStore from "../store/BackgroundStore";
import { configSyncManager } from "./ConfigSyncManager";
import { IconCache, convertWithIconRefresh } from "./IconCache";
import { kee } from "./KF";

/*
jsonrpcClient provides a JSON-RPC client and method proxies for
communication between Kee and a KeePassRPC server.
*/

// Event sessions wrap the database list as { dbs, config }; WebSocket sessions return it bare.
function readDatabaseList(sessionResponse: { sessionType: SessionType; resultWrapper?: { result?: any } }): any[] {
    const result = sessionResponse.resultWrapper?.result;
    const list = sessionResponse.sessionType === SessionType.Event ? result?.dbs : result;
    return Array.isArray(list) ? list : [];
}

// Whether a session answered with data. An error reply has no result (or one that means nothing), and null means the
// session has nothing to give, for example no database open. Either way the session gives no data.
function hasResult(sessionResponse: { resultWrapper?: { result?: any; error?: any } } | undefined): boolean {
    const resultWrapper = sessionResponse?.resultWrapper;
    if (!resultWrapper || resultWrapper.error) return false;
    return resultWrapper.result !== null && resultWrapper.result !== undefined;
}

// Names the vault that a settings sync session reported: the sorted file names of its databases, or null when it
// reported none. Kee Vault 2 names its one database after an id stored in the vault, so the name is the same on every
// device and over both session types.
function vaultIdOf(fileNames: string[]): string | null {
    const names = fileNames.filter(name => typeof name === "string" && name.length > 0).sort();
    return names.length > 0 ? JSON.stringify(names) : null;
}

// A generated password that has not been backed up yet. Kept until it is used or this time passes.
const PENDING_BACKUP_MS = 10 * 60 * 1000;

interface PendingBackup {
    password: string;
    sessionManager: ReturnType<kprpcClient["getSessionManagerByType"]>;
    url: string;
}

export class jsonrpcClient {
    private kprpcClient: kprpcClient;

    // Background-only icon data for v2 icon references. Rebuilt on every full refresh.
    private iconCache = new IconCache();

    // The only generated password waiting for its backup (back up on use). Never logged.
    private pendingBackup: PendingBackup | null = null;
    private pendingBackupTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(private store: BackgroundStore) {
        this.kprpcClient = new kprpcClient(store);
        this.kprpcClient.startWebsocketSessionManager();
    }

    // Converts a v2 response whose icon references are resolved from iconCache. A database that
    // misses gets one AllIcons refresh (see convertWithIconRefresh).
    private convertWithIcons<T>(
        convert: (resolverFor: (dbFileName: string) => IconResolver) => T
    ): Promise<T> {
        return convertWithIconRefresh(
            this.iconCache,
            dbFileName => this.refreshIcons(dbFileName),
            convert
        );
    }

    // Merges one database's icon collection from AllIcons into the cache. Only v2 sessions have
    // icon references, so nothing is requested from a v1 (Kee Vault) session.
    private async refreshIcons(dbFileName: string): Promise<void> {
        const db = this.store.state.KeePassDatabases.find(d => d.fileName === dbFileName);
        if (!dbFileName || !db) return;
        const sessionManager = this.kprpcClient.getSessionManagerByType(db.sessionType);
        if (!sessionManager?.isDtoV2Mode()) return;
        try {
            const sessionResponses = await this.kprpcClient.request(
                [sessionManager],
                "AllIcons",
                [dbFileName]
            );
            // A null result means the database has closed, which merge treats as no change.
            this.iconCache.merge(dbFileName, sessionResponses?.[0]?.resultWrapper?.result ?? null);
        } catch (ex) {
            KeeLog.warn(`Could not fetch icons for a database: ${ex?.message}`);
        }
    }

    private entryFromV2Result(result: EntryDto2): Promise<Entry> {
        return this.convertWithIcons(resolverFor => {
            const resolver = resolverFor(result.db.fileName);
            return Entry.fromKPRPCEntryDTO2(
                result,
                DatabaseSummary.fromKPRPCDatabaseSummaryDTO2(result.db, resolver),
                resolver
            );
        });
    }

    startEventSession(sessionId: string, features: string[], messageToWebPage) {
        return this.kprpcClient.startEventSession(sessionId, features, messageToWebPage);
    }

    closeEventSession() {
        this.kprpcClient.closeEventSession();
    }

    eventSessionMessageFromPage(data: VaultMessage) {
        return this.kprpcClient.eventSessionMessageFromPage(data);
    }

    // Sessions that may serve passkey RPCs (C1, SI-26, 15.2). The WebSocket session is admitted when it advertises
    // the feature. An event session is admitted only when the Kee Vault port came from a Kee Vault origin.
    passkeySessions(): (WebsocketSessionManager | EventSessionManager)[] {
        const websocket = this.kprpcClient.getSessionManagerByType(SessionType.Websocket);
        const vaultPortUrl = kee.vaultPort?.sender?.url;
        return this.kprpcClient
            .getManagersForActiveSessions()
            .filter(sm => passkeySessionAdmitted(sm.features(), sm === websocket ? "websocket" : "event", vaultPortUrl));
    }

    // One JSON-RPC call to one passkey-capable session. The caller passes the session object it was given (F-10).
    sendPasskeyRpc(session: WebsocketSessionManager | EventSessionManager, method: string, params: unknown[]) {
        return this.kprpcClient.request([session], method, params);
    }

    sessionManagerForFilename(dbFileName: string) {
        const sessionType = this.store.state.KeePassDatabases.find(db => db.fileName === dbFileName)
            .sessionType;
        return this.kprpcClient.getSessionManagerByType(sessionType);
    }

    sessionManagerForPasswordProfile(profile: string) {
        const sessionType = this.store.state.PasswordProfiles.find(p => p.name === profile).sessionType;
        return this.kprpcClient.getSessionManagerByType(sessionType);
    }

    public get eventSessionManagerIsActive(): boolean {
        return this.kprpcClient.getSessionManagerByType(SessionType.Event).isActive();
    }

    public get websocketSessionManagerIsActive(): boolean {
        return this.kprpcClient.getSessionManagerByType(SessionType.Websocket).isActive();
    }

    // True when the active WebSocket session is the Kee Vault desktop app rather than KeePass
    public get websocketServerIsKeeVault(): boolean {
        return this.kprpcClient.websocketServerIsKeeVault;
    }

    // True when the active WebSocket server can bring its window to the front
    public get websocketServerSupportsFocus(): boolean {
        return FeatureFlags.serverSupportsOpenAndFocusDatabase(
            this.kprpcClient.getSessionManagerByType(SessionType.Websocket).features()
        );
    }

    //***************************************
    // Functions below orchestrate requests to one or more KPRPC servers,
    // targeting methods exposed in the KeePassRPC server.
    // See KeePassRPCService.cs for more detail on what each method does.
    //***************************************

    launchGroupEditor(uuid: string, dbFileName: string) {
        this.kprpcClient.request(
            [this.sessionManagerForFilename(dbFileName)],
            "LaunchGroupEditor",
            [uuid, dbFileName]
        );
    }

    launchLoginEditor(uuid: string, dbFileName: string) {
        this.kprpcClient.request(
            [this.sessionManagerForFilename(dbFileName)],
            "LaunchLoginEditor",
            [uuid, dbFileName]
        );
    }

    selectAndFocusDatabase(vaultFileName: string, keepassFilename: string) {
        let sessionManager: EventSessionManager | WebsocketSessionManager;
        const smEvent = this.kprpcClient.getSessionManagerByType(SessionType.Event);
        const smWebsocket = this.kprpcClient.getSessionManagerByType(SessionType.Websocket);
        if (smEvent.isActive() && smWebsocket.isActive()) {
            if (vaultFileName && !keepassFilename) {
                sessionManager = smEvent;
            } else if (keepassFilename && !vaultFileName) {
                sessionManager = smWebsocket;
            } else {
                sessionManager = smEvent;
            }
        } else if (smEvent.isActive()) {
            sessionManager = smEvent;
        } else if (smWebsocket.isActive()) {
            sessionManager = smWebsocket;
        }
        if (!sessionManager) {
            KeeLog.info("No active session found");
            return null;
        }
        if (sessionManager instanceof WebsocketSessionManager) {
            this.kprpcClient.request([sessionManager], "OpenAndFocusDatabase", [
                keepassFilename,
                false
            ]);
        }

        return sessionManager instanceof EventSessionManager
            ? SessionType.Event
            : SessionType.Websocket;
    }

    selectDB(fileName: string, requestFocusReturn: boolean, sessionType: SessionType) {
        const sessionManager = sessionType
            ? this.kprpcClient.getSessionManagerByType(sessionType)
            : null;

        // Requesting return focus is default behaviour for ChangeDatabase so we know if we want to
        // suppress that behaviour we must use the OpenAndFocusDatabase feature.
        if (!requestFocusReturn) {
            // Sanity check
            if (sessionManager instanceof EventSessionManager) {
                KeeLog.error("Kee Vault does not support OpenAndFocusDatabase feature");
                return;
            }
            this.kprpcClient.request([sessionManager], "OpenAndFocusDatabase", [
                fileName,
                requestFocusReturn
            ]);
        } else {
            this.kprpcClient.request([sessionManager], "ChangeDatabase", [fileName, false]);
        }
    }

    // The DTO for a write to this session. An expiry is only sent to a server that advertises the
    // expiry write flag (v1 payloads never carry one).
    private writeDtoFor(entry: Entry, sessionManager: EventSessionManager | WebsocketSessionManager, forAdd: boolean) {
        if (!sessionManager.isDtoV2Mode()) return Entry.toKPRPCEntryDTO(entry);
        return Entry.toKPRPCEntryDTO2(
            entry,
            FeatureFlags.serverSupportsEntryExpiryWrite(sessionManager.features()),
            forAdd
        );
    }

    async addLogin(entry: Entry, parentUUID: string, dbFileName: string) {
        const sessionManager = this.sessionManagerForFilename(dbFileName);
        const jslogin = this.writeDtoFor(entry, sessionManager, true);
        const sessionResponses = await this.kprpcClient.request(
            [sessionManager],
            sessionManager.isDtoV2Mode() ? "AddEntry" : "AddLogin",
            [jslogin, parentUUID, dbFileName]
        );
        const result = sessionResponses?.[0].resultWrapper?.result;
        if (result) {
            if (sessionManager.isDtoV2Mode()) {
                return this.entryFromV2Result(result);
            } else {
                const db = DatabaseSummary.fromKPRPCDatabaseSummaryDTO(result.db);
                return Entry.fromKPRPCEntryDTO(result, db);
            }
        }
        return null;
    }

    async updateLogin(entry: Entry, oldLoginUUID: string, dbFileName: string) {
        const sessionManager = this.sessionManagerForFilename(dbFileName);
        const jslogin = this.writeDtoFor(entry, sessionManager, false);

        const urlMergeMode = serverAdvertises(sessionManager.features(), KPRPC_FEATURE_ENTRY_URL_REPLACEMENT)
            ? 5
            : 2;
        const sessionResponses = await this.kprpcClient.request([sessionManager], sessionManager.isDtoV2Mode() ? "UpdateEntry" : "UpdateLogin", [
            jslogin,
            oldLoginUUID,
            urlMergeMode,
            dbFileName
        ]);
        const result = sessionResponses?.[0].resultWrapper?.result;
        if (result) {
            if (sessionManager.isDtoV2Mode()) {
                return this.entryFromV2Result(result);
            } else {
                const db = DatabaseSummary.fromKPRPCDatabaseSummaryDTO(result.db);
                return Entry.fromKPRPCEntryDTO(result, db);
            }
        }
        return null;
    }

    async findLogins(
        fullURL: string,
        httpRealm: string,
        uuid: string,
        dbFileName: string,
        freeText: string,
        username: string
    ) {
        if (this.store.state.KeePassDatabases.length <= 0) {
            return [];
        }

        // This has no meaning any more and is ignored in KPRPC 1.10+ but if
        // we don't supply it to older versions of KPRPC, all non-matching
        // entries will have their URLs tested twice before they are determined
        // to be not a match.
        const lst = "LSTnoForms";

        if (dbFileName == undefined || dbFileName == null || dbFileName == "") {
            if (!configManager.current.searchAllOpenDBs) {
                dbFileName =
                    this.store.state.KeePassDatabases[this.store.state.ActiveKeePassDatabaseIndex].fileName;
            } else dbFileName = "";
        }

        // If we have been asked to search in a specific DB filename (possibly implicitly by
        // user settings) we can search in just that session, otherwise we search them all
        const potentialSessionManagers: (WebsocketSessionManager | EventSessionManager)[] = [];
        if (dbFileName) potentialSessionManagers.push(this.sessionManagerForFilename(dbFileName));
        else {
            potentialSessionManagers.push(...this.kprpcClient.getManagersForActiveSessions());
        }

        const sessionManagers = potentialSessionManagers.filter(
            sm =>
                (sm instanceof EventSessionManager &&
                    this.store.state.KeePassDatabases.some(db => db.sessionType == SessionType.Event)) ||
                (sm instanceof WebsocketSessionManager &&
                    this.store.state.KeePassDatabases.some(
                        db => db.sessionType == SessionType.Websocket
                    ))
        );

        if (sessionManagers.length <= 0) {
            return [];
        }

        const urls = [];

        if (fullURL) {
            urls.push(fullURL);

            // Google treat youtube.com and google.com as the same property when authenticating
            //TODO:v: extend to wider concept of equivelent domains (beware ownership changes)
            if (fullURL.search(/^https:\/\/accounts\.youtube\.com\/?/) >= 0) {
                urls.push("https://accounts.google.com");
            }
        }

        const sessionManagersDtoV1 = sessionManagers.filter(sm => !sm.isDtoV2Mode());
        const sessionManagersDtoV2 = sessionManagers.filter(sm => sm.isDtoV2Mode());
        const sessionResponsesDtoV1 = sessionManagersDtoV1.length > 0 ? await this.kprpcClient.request(sessionManagersDtoV1, "FindLogins", [
            urls,
            null,
            httpRealm,
            lst,
            false,
            uuid,
            dbFileName,
            freeText,
            username
        ]) : [];
        const sessionResponsesDtoV2 = sessionManagersDtoV2.length > 0 ? await this.kprpcClient.request(sessionManagersDtoV2, "FindEntries", [
            urls,
            false,
            uuid,
            dbFileName,
            freeText,
            username
        ]) : [];
        const results: Entry[] = [];
        for (const sessionResponse of sessionResponsesDtoV1) {
            if (sessionResponse.resultWrapper?.result?.[0]) {
                const firstDb = sessionResponse.resultWrapper.result[0].db;
                results.push(
                    ...sessionResponse.resultWrapper.result.map((res: EntryDto) =>
                        Entry.fromKPRPCFindResultDTO(res, firstDb)
                    )
                );
            }
        }
        const v2Results = await this.convertWithIcons(resolverFor => {
            const entries: Entry[] = [];
            for (const sessionResponse of sessionResponsesDtoV2) {
                if (sessionResponse.resultWrapper?.result?.[0]) {
                    const firstDb = sessionResponse.resultWrapper.result[0].db;
                    entries.push(
                        ...sessionResponse.resultWrapper.result.map((res: EntryDto2) =>
                            Entry.fromKPRPCFindResultDTO2(res, firstDb, resolverFor)
                        )
                    );
                }
            }
            return entries;
        });
        results.push(...v2Results);
        return results;
    }

    // Settings sync uses a single source at a time. The extension may be connected to a web vault
    // (event session) and a desktop server (WebSocket session) at once, possibly for different
    // vaults, so mixing both would corrupt the cached sync state. The event session wins when
    // active, which preserves Kee Vault 1 behaviour. A WebSocket session is only used when its
    // server advertises BROWSER_SETTINGS_SYNC; KeePassRPC never does so it never receives any
    // settings sync calls.
    settingsSyncSession(): EventSessionManager | WebsocketSessionManager | null {
        const smEvent = this.kprpcClient.getSessionManagerByType(SessionType.Event);
        if (smEvent?.isActive()) {
            return smEvent;
        }
        const smWebsocket = this.kprpcClient.getSessionManagerByType(SessionType.Websocket);
        if (smWebsocket?.isActive() && FeatureFlags.serverSupportsSettingsSync(smWebsocket.features())) {
            return smWebsocket;
        }
        return null;
    }

    async getAllDatabases() {
        const activeSessions = this.kprpcClient.getManagersForActiveSessions();
        const syncSession = this.settingsSyncSession();

        const sessionManagersDtoV1 = activeSessions.filter(sm => !sm.isDtoV2Mode());
        const sessionManagersDtoV2 = activeSessions.filter(sm => sm.isDtoV2Mode());
        const sessionResponsesDtoV1 = sessionManagersDtoV1.length > 0 ? await this.kprpcClient.request(
            sessionManagersDtoV1,
            "GetAllDatabases",
            null
        ) : [];
        const sessionResponsesDtoV2 = sessionManagersDtoV2.length > 0 ? await this.kprpcClient.request(
            sessionManagersDtoV2,
            "AllDatabasesAndIcons",
            [false]
        ) : [];
        const dbs: Database[] = [];
        const sessionResponses = sessionResponsesDtoV1.map(sr => ({sr: sr, v: 1})).concat(sessionResponsesDtoV2.map(sr => ({sr: sr, v: 2})));
        sessionResponses.sort(s => (s.sr.sessionType === SessionType.Event ? -1 : 1));

        // Rebuild the icon cache from this refresh before converting any v2 database, so that
        // icon references can be resolved. Each v2 result is { database, icons }.
        const v2IconCollections = sessionResponses
            .filter(s => s.v == 2 && hasResult(s.sr))
            .flatMap(s =>
                (readDatabaseList(s.sr) as DatabaseAndIconsDto2[]).map(d => ({
                    dbFileName: d.database?.fileName,
                    icons: d.icons
                }))
            );
        this.iconCache.rebuild(v2IconCollections);

        // The file names each session reported, whether or not a database of the same name came first from another one
        const fileNamesBySession = new Map<SessionType, string[]>();
        for (const sessionResponseWrapper of sessionResponses) {
            const sessionResponse = sessionResponseWrapper.sr;
            if (hasResult(sessionResponse)) {
                // The shape follows the session type: event sessions (Kee Vault) wrap the list as
                // { dbs, config } for both DTO versions, WebSocket sessions (KeePassRPC) return the
                // bare array.
                const isEventResponse = sessionResponse.sessionType === SessionType.Event;
                const recievedDBs = readDatabaseList(sessionResponse);
                for (const item of recievedDBs as Array<DatabaseDto | DatabaseAndIconsDto2>) {
                    const isV2 = sessionResponseWrapper.v == 2;
                    const db = isV2 ? (item as DatabaseAndIconsDto2).database : (item as DatabaseDto);
                    if (!db) continue;
                    fileNamesBySession.set(sessionResponse.sessionType, [
                        ...(fileNamesBySession.get(sessionResponse.sessionType) ?? []),
                        db.fileName
                    ]);
                    if (!dbs.find(d => d.fileName === db.fileName)) {
                        dbs.push(
                            isV2 ? Database.fromKPRPCDatabaseDTO2(
                                db as DatabaseDto2,
                                sessionResponse.sessionType,
                                sessionResponse.features,
                                this.iconCache.resolverFor(db.fileName)
                            ) : Database.fromKPRPCDatabaseDTO(
                                db as DatabaseDto,
                                sessionResponse.sessionType,
                                sessionResponse.features
                            )
                        );
                    } else {
                        KeeLog.info("Database with duplicate file name found. Ignoring.");
                    }
                }
                if (isEventResponse && syncSession instanceof EventSessionManager) {
                    // Runs before kee.updateKeePassDatabases below, in the same synchronous code, so that anything the
                    // sync manager sends waits until the database list is current
                    configSyncManager.updateFromRemoteConfig(
                        sessionResponse.resultWrapper.result.config,
                        SessionType.Event,
                        vaultIdOf(fileNamesBySession.get(SessionType.Event) ?? [])
                    );
                }
            }
        }
        this.logIconDiagnostics(sessionResponses.map(s => ({ v: s.v, sr: s.sr })), dbs);
        kee.updateKeePassDatabases(dbs);
        // Fire-and-forget (V2-C2): refresh the passkey capabilities of the admitted sessions after every
        // database refresh. It never rejects and is not awaited, so it cannot delay or break this refresh.
        void refreshPasskeyCapabilities(
            (session, method, params) => this.sendPasskeyRpc(session as never, method, params),
            () => this.passkeySessions()
        );

        // Desktop servers (WebSocket) do not bundle the settings with the database list so we have
        // to ask for them. A failure here must never break the database refresh.
        if (syncSession instanceof WebsocketSessionManager) {
            try {
                const settingsResponses = await this.kprpcClient.request([syncSession], "GetAddonSettings", []);
                const result = hasResult(settingsResponses?.[0]) ? settingsResponses[0].resultWrapper.result : null;
                if (result) {
                    configSyncManager.updateFromRemoteConfig(
                        result,
                        SessionType.Websocket,
                        vaultIdOf(fileNamesBySession.get(SessionType.Websocket) ?? [])
                    );
                }
            } catch (ex) {
                KeeLog.warn(`Failed to get addon settings from the server: ${ex?.message}`);
            }
        }
    }

    // Info-level only (Kee log level 3). Helps to see why entries show server-supplied base64 icons
    // instead of the bundled standard icons: which DTO version each session uses, whether the server
    // advertises DTO v2 R2, and whether sampled entries resolved from a standard icon index.
    private logIconDiagnostics(sessions: { v: number; sr: { sessionType: SessionType; features: string[] } }[], dbs: Database[]) {
        try {
            for (const { v, sr } of sessions) {
                KeeLog.info(
                    `Icons: session type ${sr.sessionType} uses DTO v${v}; server advertises DTO_V2_R2=${sr.features ? serverAdvertises(sr.features, KPRPC_FEATURE_DTO_V2_R2) : undefined}`
                );
            }
            for (const db of dbs) {
                const sample = (group: Group): EntrySummary | undefined =>
                    group.entrySummaries?.[0] ?? group.groups?.map(sample).find(e => e);
                const entry = sample(db.root);
                if (!entry) continue;
                KeeLog.info(
                    `Icons: sampled entry in "${db.name}": standard icon index ${entry.icon.index ?? "none"}, image ${entry.icon.iconImageData?.length ?? 0} base64 chars (bundled 64px icons are about 400-3000)`
                );
            }
        } catch (ex) {
            KeeLog.warn(`Icon diagnostics failed: ${ex?.message}`);
        }
    }

    // Resolves with the reply, so that the caller can tell whether the settings were stored. Nothing is sent, and
    // undefined returned, when no session syncs settings.
    updateAddonSettings(settings: Partial<Config>, version: number) {
        // Same single-source rule as when reading the settings
        const sessionManager = this.settingsSyncSession();
        if (!sessionManager) {
            return;
        }

        return this.kprpcClient.request([sessionManager], "UpdateAddonSettings", [settings, version]);
    }

    async getPasswordProfiles() {
        const activeSessions = this.kprpcClient.getManagersForActiveSessions();

        const sessionResponses = await this.kprpcClient.request(
            activeSessions,
            "GetPasswordProfiles",
            null
        );
        const profiles: PasswordProfile[] = [];
        sessionResponses.sort(s => (s.sessionType === SessionType.Event ? -1 : 1));
        for (const sessionResponse of sessionResponses) {
            if (hasResult(sessionResponse) && Array.isArray(sessionResponse.resultWrapper.result)) {
                for (const profileName of sessionResponse.resultWrapper.result as string[]) {
                    if (!profiles.find(p => p.name === profileName)) {
                        profiles.push({
                            name: profileName,
                            sessionType: sessionResponse.sessionType
                        });
                    } else {
                        KeeLog.debug("Password profile with duplicate name found. Ignoring.");
                    }
                }
            }
        }
        return profiles;
    }

    // Replaces the pending backup. Only sessions that support backup on use get one: the others have
    // already stored their backup when they generated the password.
    private setPendingBackup(backup: PendingBackup | null) {
        if (this.pendingBackupTimer !== undefined) clearTimeout(this.pendingBackupTimer);
        this.pendingBackupTimer = undefined;
        this.pendingBackup = backup;
        if (backup) {
            this.pendingBackupTimer = setTimeout(() => {
                this.pendingBackup = null;
                this.pendingBackupTimer = undefined;
            }, PENDING_BACKUP_MS);
        }
    }

    async generatePassword(profileName: string, url: string): Promise<string> {
        const session = this.sessionManagerForPasswordProfile(profileName);
        const backupOnUse = FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse(session.features());
        const sessionResponses = await this.kprpcClient.request(
            [session],
            backupOnUse ? "GeneratePasswordWithoutBackup" : "GeneratePassword",
            backupOnUse ? [profileName] : [profileName, url]
        );
        const sessionResponse = sessionResponses[0];
        if (hasResult(sessionResponse)) {
            const password = sessionResponse.resultWrapper.result;
            this.setPendingBackup(backupOnUse ? { password, sessionManager: session, url } : null);
            return password;
        }
    }

    // Stores the backup of a generated password, but only the one pending password, and only once:
    // the pending backup is cleared before the request is sent. Any other password is ignored.
    async backupGeneratedPassword(password: string): Promise<void> {
        const pending = this.pendingBackup;
        if (!pending || pending.password !== password) return;
        this.setPendingBackup(null);
        await this.kprpcClient.request([pending.sessionManager], "BackupGeneratedPassword", [
            password,
            pending.url
        ]);
    }

    // The first active session that advertises KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE, event session
    // first (the same order as getPasswordProfiles). A site-rules profile has no profile name, so it
    // cannot pick a session by sessionType the way generatePassword does.
    customPasswordProfileSessionManager() {
        return this.kprpcClient
            .getManagersForActiveSessions()
            .find(sm => FeatureFlags.serverSupportsCustomPasswordProfile(sm.features()));
    }

    supportsCustomPasswordProfile(): boolean {
        return !!this.customPasswordProfileSessionManager();
    }

    // Throws when no connected session supports the feature, or the server returns no password.
    // The caller decides how to fall back; the error never contains a password.
    async generatePasswordFromProfile(profile: CustomPasswordProfile, url: string): Promise<string> {
        const session = this.customPasswordProfileSessionManager();
        if (!session) {
            throw new Error("The connected password manager does not support generating passwords from site rules.");
        }
        const backupOnUse = FeatureFlags.serverSupportsGeneratedPasswordBackupOnUse(session.features());
        const sessionResponses = await this.kprpcClient.request(
            [session],
            backupOnUse ? "GeneratePasswordFromProfileWithoutBackup" : "GeneratePasswordFromProfile",
            backupOnUse ? [profile] : [profile, url]
        );
        const result = sessionResponses[0]?.resultWrapper.result;
        if (typeof result !== "string" || result.length === 0) {
            throw new Error("The password manager did not return a password for the site rules.");
        }
        this.setPendingBackup(backupOnUse ? { password: result, sessionManager: session, url } : null);
        return result;
    }
}
