import { readFileSync } from "fs";
import type { MockDatabase, MockEntry } from "../mock/vaultModel";
import { defaultLoginFields } from "../mock/vaultModel";
import { DEMO_DATA_PATH } from "./paths";

// One entry of the shared demo vault (kee-marketing/demo_data.json). Only the fields the
// add-on uses for matching and filling are read; the rest (notes, tags, attachments, TOTP) is not
// part of the mock's model and is not shown.
interface DemoEntry {
    id: string;
    group: string;
    title: string;
    username: string;
    password: string;
    urls: string[];
    icon?: string;
}

interface DemoData {
    vaultName: string;
    entries: DemoEntry[];
}

// KeePass standard icon index (the PwIcon order that the add-on's bundled icon list is indexed by) for
// each icon name used in demo_data.json. An unknown name is an error, so a new icon cannot silently
// show as the default key.
export const KEEPASS_ICON_INDEX: Record<string, string> = {
    Key: "0",
    NetworkServer: "3",
    UserCommunication: "5",
    Identity: "9",
    Screen: "23",
    EMail: "19",
    Homebanking: "37",
    Package: "47",
    Book: "56",
    UserKey: "58",
    Money: "66"
};

function iconIndexOf(entry: DemoEntry): string | undefined {
    if (!entry.icon) return undefined;
    const index = KEEPASS_ICON_INDEX[entry.icon];
    if (index === undefined) throw new Error(`demo entry "${entry.title}" has an icon with no KeePass index: ${entry.icon}`);
    return index;
}

export interface DemoVault {
    vaultName: string;
    fileName: string;
    database: MockDatabase;
}

// Reads the shared demo data at run time and maps it to the mock's database model. Every entry goes
// into the one database named after the vault ("My Kee Vault").
export function loadDemoVault(path: string = DEMO_DATA_PATH): DemoVault {
    const demo = JSON.parse(readFileSync(path, "utf8")) as DemoData;
    const fileName = "my-kee-vault.kdbx";
    const entries: MockEntry[] = demo.entries.map(e => ({
        uniqueID: Buffer.from(e.id).toString("base64"),
        title: e.title,
        urls: e.urls,
        behaviour: "Default",
        fields: defaultLoginFields(e.username, e.password),
        iconIndex: iconIndexOf(e),
        dbFileName: fileName
    }));
    return {
        vaultName: demo.vaultName,
        fileName,
        database: {
            name: demo.vaultName,
            fileName,
            active: true,
            customIcons: [],
            entries
        }
    };
}
