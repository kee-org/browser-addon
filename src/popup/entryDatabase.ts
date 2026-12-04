import type { Entry } from "../common/model/Entry";
import type { Database } from "../common/model/Database";

// The name of the database an entry is in, for the expanded entry view. "" when fewer than two
// databases are open (there is then nothing to tell apart) or when the database is unknown.
// Falls back to the open database with the same file name, then to the file name itself.
export function entryDatabaseLabel(entry: Entry | undefined, openDatabases: Database[] | undefined): string {
    if (!entry || !openDatabases || openDatabases.length < 2) return "";
    const fileName = entry.database?.fileName || "";
    const name =
        entry.database?.name ||
        (fileName ? openDatabases.find(db => db.fileName === fileName)?.name : "") ||
        fileName;
    return name || "";
}
