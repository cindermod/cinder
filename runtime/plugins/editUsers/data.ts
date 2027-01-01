/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";

// Vencord's values, so that settings from there mean the same here.
export const enum OverrideFlags {
    None = 0,
    PreferServerNicks = 1 << 0,
    DisableNicks = 1 << 1,
    OverrideRoleColor = 1 << 6,
}

// Vencord's other fields (pictures, the banner's colour, cosmetics, tag) are kept if they are there, but not used.
export interface UserOverride {
    username: string;
    /** "rrggbb", as in Vencord. */
    usernameColor: string;
    pronouns: string;
    flags: OverrideFlags;
}

export const emptyOverride: UserOverride = Object.freeze({
    username: "",
    usernameColor: "",
    pronouns: "",
    flags: OverrideFlags.None,
});

export const settings = definePluginSettings({})
    .withPrivateSettings<{
        users?: Record<string, Partial<UserOverride>>;
    }>(["users"]);

export function getUserOverride(userId?: string): Partial<UserOverride> {
    return userId ? settings.store.users?.[userId] ?? emptyOverride : emptyOverride;
}

export function saveUserOverride(userId: string, override: Partial<UserOverride>) {
    const users = { ...settings.store.users };
    if (Object.values(override).some(Boolean)) {
        users[userId] = override;
    } else {
        delete users[userId];
    }
    settings.store.users = users;
}

export const hasFlag = (field: OverrideFlags | undefined, flag: OverrideFlags) => Boolean((field ?? 0) & flag);

/** "#F00", "ff0000" ... as "ff0000"; undefined for what isn't a colour. */
export function parseColor(text: string) {
    const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1].toLowerCase();
    return hex?.length === 3 ? [...hex].map(c => c + c).join("") : hex;
}

export function getNameColor(userId: string | undefined, hasRoleColor?: boolean) {
    const { usernameColor, flags } = getUserOverride(userId);
    const hex = parseColor(String(usernameColor ?? ""));
    if (!hex || hasRoleColor && !hasFlag(flags, OverrideFlags.OverrideRoleColor)) return;
    return hex === "000000" ? "#010101" : `#${hex}`;   // (0 means "no colour" to Cinder)
}

export function getName(userId: string | undefined, nickname?: string | null) {
    const { username, flags } = getUserOverride(userId);
    if (hasFlag(flags, OverrideFlags.DisableNicks)) {
        return username || undefined;
    }

    if (hasFlag(flags, OverrideFlags.PreferServerNicks) && nickname) {
        return nickname;
    }
    return username || nickname || undefined;
}
