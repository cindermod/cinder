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
}

// Vencord's other fields (colours, pictures, cosmetics, tag) are kept if they are there, but not used.
export interface UserOverride {
    username: string;
    pronouns: string;
    flags: OverrideFlags;
}

export const emptyOverride: UserOverride = Object.freeze({
    username: "",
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
