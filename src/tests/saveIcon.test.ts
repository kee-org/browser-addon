import { describe, expect, it } from "vitest";
import { Entry } from "../common/model/Entry";
import { Icon } from "../common/model/Icon";
import { isDefaultKeyIcon, iconForSave } from "../common/saveIcon";

const favicon = "ZmF2aWNvbg==";
const faviconPage = "https://login.example.com/x";
const defaultIcon: Icon = { version: 1, iconImageData: "STANDARD-0", index: "0" };
const customIcon: Icon = { version: 1, iconImageData: "CUSTOM-AB12", refId: "AB12" };
const otherStandardIcon: Icon = { version: 1, iconImageData: "STANDARD-49", index: "49" };
const v1Icon: Icon = { version: 1, iconImageData: "V1-BASE64" };

function entryWith(icon: Icon, URLs = ["https://www.example.com/"]): Entry {
    return new Entry({ URLs, icon });
}

describe("isDefaultKeyIcon", () => {
    it("is true only for the standard icon with index 0", () => {
        expect(isDefaultKeyIcon(defaultIcon)).toBe(true);
        expect(isDefaultKeyIcon(otherStandardIcon)).toBe(false);
        expect(isDefaultKeyIcon(customIcon)).toBe(false);
        expect(isDefaultKeyIcon(v1Icon)).toBe(false);
        expect(isDefaultKeyIcon(null)).toBe(false);
        expect(isDefaultKeyIcon(undefined)).toBe(false);
    });
});

describe("iconForSave on create", () => {
    it("uses the favicon when saveFavicons is on", () => {
        const icon = iconForSave({
            isUpdate: false,
            saveFavicons: true,
            favicon,
            faviconPageUrl: faviconPage,
            entry: entryWith(defaultIcon)
        });
        expect(icon).toEqual({ version: 1, iconImageData: favicon });
    });

    it("sends no icon without a favicon", () => {
        expect(iconForSave({ isUpdate: false, saveFavicons: true, entry: entryWith(defaultIcon) })).toBeNull();
    });

    it("sends no icon when saveFavicons is off", () => {
        expect(
            iconForSave({
                isUpdate: false,
                saveFavicons: false,
                favicon,
                faviconPageUrl: faviconPage,
                entry: entryWith(defaultIcon)
            })
        ).toBeNull();
    });
});

describe("iconForSave on update", () => {
    const base = { isUpdate: true, saveFavicons: true, favicon, faviconPageUrl: faviconPage };

    it("uses the favicon for the default key icon when the favicon page is the same site", () => {
        const icon = iconForSave({ ...base, entry: entryWith(defaultIcon) });
        expect(icon).toEqual({ version: 1, iconImageData: favicon });
        expect(icon.index).toBeUndefined();
        expect(icon.refId).toBeUndefined();
    });

    it("keeps a custom icon (refId) unchanged", () => {
        const entry = entryWith(customIcon);
        const icon = iconForSave({ ...base, entry });
        expect(icon).toBe(entry.icon);
        expect(icon).toEqual({ version: 1, iconImageData: "CUSTOM-AB12", refId: "AB12" });
    });

    it("keeps a different standard icon (index 49) unchanged", () => {
        const entry = entryWith(otherStandardIcon);
        expect(iconForSave({ ...base, entry })).toBe(entry.icon);
    });

    it("keeps the default icon when the favicon page is on another site", () => {
        const entry = entryWith(defaultIcon);
        expect(iconForSave({ ...base, faviconPageUrl: "https://other.test/", entry })).toBe(entry.icon);
    });

    it("keeps the default icon when there is no favicon page URL", () => {
        const entry = entryWith(defaultIcon);
        expect(iconForSave({ ...base, faviconPageUrl: undefined, entry })).toBe(entry.icon);
    });

    it("keeps the default icon when saveFavicons is off", () => {
        const entry = entryWith(defaultIcon);
        expect(iconForSave({ ...base, saveFavicons: false, entry })).toBe(entry.icon);
    });

    it("keeps a v1 icon (base64 only) unchanged even when the favicon page is the same site", () => {
        const entry = entryWith(v1Icon);
        expect(iconForSave({ ...base, entry })).toBe(entry.icon);
    });

    it("keeps the entry's own icon when there is no favicon", () => {
        const entry = entryWith(defaultIcon);
        expect(iconForSave({ ...base, favicon: null, entry })).toBe(entry.icon);
    });
});
