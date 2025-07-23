import type { Icon as IconDto } from "./KPRPCDTOs";

// Turns a v2 icon member into base64 image data ("" when it cannot be resolved), and
// supplies the database's own icon, which Database2.icon no longer carries once the client
// offers KPRPC_FEATURE_ICON_REFERENCES. Implemented in the background (IconCache), so this
// model and the UI only ever see base64.
export interface IconResolver {
    resolve(icon: IconDto | undefined): string;
    databaseIcon(): string;
}

export class Icon {
    version = 1;

    // A base64 encoding of the icon for this entry. It will always be a
    // PNG when populated from KeePass but could be other formats when first
    // loading a favicon from a website. (Hopefully this will be an easy exception
    // to deal with but if not we can add a mime type field to this object too)
    iconImageData: string;

    // Set when a v2 server identified this icon as a standard KeePass icon (its index, as a string).
    // The image data is then Kee's own bundled copy, which the server would not recognise as the
    // standard icon, so an unchanged icon is written back as { index } rather than as base64 (which
    // would create a custom icon in the database). Anything that replaces iconImageData must drop it.
    index?: string;

    // Set when a v2 server identified this icon as a custom icon in the database (its refId). An
    // unchanged icon is written back as { refId } rather than as base64, which would otherwise create
    // a duplicate custom icon or put it in the wrong database. Anything that replaces iconImageData
    // must drop it, as with index.
    refId?: string;

    // Without a resolver only the base64 member is read, so index and refId icons come back as "".
    // With a resolver, the resolver decides (refId, index, base64, or "" when unknown).
    public static fromDto2(dto?: IconDto, resolver?: IconResolver): Icon {
        const icon: Icon = resolver
            ? { version: 1, iconImageData: resolver.resolve(dto) }
            : { version: 1, iconImageData: dto?.base64 ?? "" };
        // Only when the image resolved, so an unresolvable index is never written back.
        if (icon.iconImageData && dto?.index !== undefined && dto.index !== null && dto.index !== "" && !dto.refId) {
            icon.index = String(dto.index);
        }
        // Same rule as index: only when the image resolved, so an unresolvable refId is never written back.
        if (icon.iconImageData && dto?.refId) {
            icon.refId = String(dto.refId);
        }
        return icon;
    }

    // A database's icon is the resolver's database icon when the server sent no icon member
    // (Database2.icon is null when the client offers KPRPC_FEATURE_ICON_REFERENCES).
    public static fromDatabaseDto2(dto?: IconDto, resolver?: IconResolver): Icon {
        if (resolver && !dto) return { version: 1, iconImageData: resolver.databaseIcon() };
        return Icon.fromDto2(dto, resolver);
    }
}
