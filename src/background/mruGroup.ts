// Key under which the "primary" most-recently-used group is stored, regardless of database.
export const PRIMARY_MRU_GROUP_KEY = "{<{{<<kee-primary>>}}>}";

// Records the group the user last chose for a NEW entry. Only call this when creating an entry:
// editing an existing entry reuses that entry's own group and must not change the preference.
export function rememberMruGroup(
    config: { mruGroup?: { [key: string]: string } },
    dbFileName: string,
    groupUuid: string
) {
    if (!config.mruGroup) config.mruGroup = {};
    config.mruGroup[dbFileName] = groupUuid;
    config.mruGroup[PRIMARY_MRU_GROUP_KEY] = groupUuid;
}
