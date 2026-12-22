import { Entry, type EntryPasskey } from "./Entry";
import { Icon, IconResolver } from "./Icon";
import { utils } from "../utils";
import { EntrySummaryDto, LightEntryDto2 } from "./KPRPCDTOs";

export class EntrySummary {
    icon: Icon;
    usernameValue: string;
    usernameName: string;
    path: string;
    title: string;
    uRLs: string[];
    url: string;
    uuid: string;
    dbFileName: string;
    relevanceScore: number;
    // ISO 8601 UTC string (yyyy-MM-ddTHH:mm:ssZ), or undefined if the entry does not expire or the
    // server did not say. Not displayed, matched or sorted on yet (decision D8).
    readonly expiryTime?: string;
    // The server's authenticationMethods (v2 only), so search can show a passkey-only entry. Passthrough.
    readonly authenticationMethods?: string[];
    // The passkey summary (see EntryPasskey), so search can find an entry by its site (rpId).
    readonly passkey?: EntryPasskey;
    // Breach status, see Entry.passwordLeaked. Undefined when unknown.
    readonly passwordLeaked?: boolean;
    readonly passwordLeakCount?: number;
    fullDetails?: Entry; //TODO:5: remove circular reference by maintaining independent Entry lookup by uuid?
    isPreferredMatch?: boolean;
    isFlowMatch?: boolean;
    // The step of the entry that matched the current form (or "all"), and how many numbered steps the
    // entry has. Transient, set by the page's matching only.
    matchedStep?: number | "all";
    stepTotal?: number;

    constructor(e: Partial<EntrySummary>) {
        this.icon = e.icon || { version: 1, iconImageData: "" };
        this.usernameValue = e.usernameValue || "<no username>";
        this.usernameName = e.usernameName || "<no username>";
        this.path = e.path || "UNKNOWN PATH";
        this.title = e.title || "";
        this.uRLs = e.uRLs || [];
        this.url = e?.url || "";
        this.uuid = e.uuid || utils.newGUID();
        this.dbFileName = e.dbFileName || "";
        this.relevanceScore = e.relevanceScore;
        this.expiryTime = e.expiryTime;
        this.authenticationMethods = e.authenticationMethods;
        this.passkey = e.passkey;
        this.passwordLeaked = e.passwordLeaked;
        this.passwordLeakCount = e.passwordLeakCount;
        this.fullDetails = e.fullDetails;
        this.isPreferredMatch = e.isPreferredMatch;
        this.isFlowMatch = e.isFlowMatch;
        this.matchedStep = e.matchedStep;
        this.stepTotal = e.stepTotal;
    }

    public static fromEntry(entry: Entry) {
        return new EntrySummary({
            icon: entry.icon,
            usernameValue: Entry.getUsernameField(entry)?.value,
            usernameName: Entry.getUsernameField(entry)?.name,
            title: entry.title,
            uRLs: entry.URLs,
            url: entry?.URLs[0],
            uuid: entry.uuid,
            dbFileName: entry.database.fileName,
            expiryTime: entry.expiryTime,
            authenticationMethods: entry.authenticationMethods,
            passkey: entry.passkey,
            passwordLeaked: entry.passwordLeaked,
            passwordLeakCount: entry.passwordLeakCount,
            fullDetails: entry,
            isPreferredMatch: entry.isPreferredMatch,
            isFlowMatch: entry.isFlowMatch,
            matchedStep: entry.matchedStep,
            stepTotal: Entry.stepCount(entry)
        });
    }

    public static fromKPRPCEntrySummaryDTO(
        entrySummaryDto: EntrySummaryDto,
        path: string,
        dbFileName: string
    ) {
        return new EntrySummary({
            icon: { version: 1, iconImageData: entrySummaryDto.iconImageData },
            usernameValue: entrySummaryDto.usernameValue,
            usernameName: entrySummaryDto.usernameName,
            path,
            title: entrySummaryDto.title,
            uRLs: entrySummaryDto.uRLs,
            url: entrySummaryDto?.uRLs[0],
            uuid: entrySummaryDto.uniqueID,
            dbFileName
        });
    }

    public static fromKPRPCLightEntryDto2(
        lightEntryDto2: LightEntryDto2,
        path: string,
        dbFileName: string,
        resolver?: IconResolver
    ) {
        return new EntrySummary({
            icon: Icon.fromDto2(lightEntryDto2.icon, resolver),
            usernameValue: lightEntryDto2.usernameValue,
            usernameName: lightEntryDto2.usernameName,
            path,
            title: lightEntryDto2.title,
            uRLs: lightEntryDto2.urls,
            url: lightEntryDto2?.urls[0],
            uuid: lightEntryDto2.uniqueID,
            dbFileName,
            expiryTime: Entry.parseExpiryTime(lightEntryDto2.expiryTime),
            authenticationMethods: Entry.parseAuthenticationMethods(lightEntryDto2.authenticationMethods),
            passkey: Entry.parsePasskey(lightEntryDto2.passkey),
            passwordLeaked: Entry.parsePasswordLeaked(lightEntryDto2.passwordLeaked),
            passwordLeakCount: Entry.parsePasswordLeakCount(lightEntryDto2.passwordLeakCount)
        });
    }
}
