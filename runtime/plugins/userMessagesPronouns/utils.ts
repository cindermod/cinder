/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SelectedGuildStore } from "@webpack/common";

import { ProfilePronouns as UserProfileStore } from "./profiles";
import { PronounsFormat, settings } from "./settings";

// Vencord: a useStateFromStores hook; Cinder asks again each time Phoenix draws the header.
function useDiscordPronouns(id: string, useGlobalProfile: boolean = false): string | undefined {
    const globalPronouns = UserProfileStore.getUserProfile(id)?.pronouns;
    if (useGlobalProfile) {
        return globalPronouns;
    }

    return UserProfileStore.getGuildMemberProfile(id, SelectedGuildStore.getGuildId()!)?.pronouns || globalPronouns;
}

export function useFormattedPronouns(id: string, useGlobalProfile: boolean = false) {
    const pronouns = useDiscordPronouns(id, useGlobalProfile)?.trim().replace(/\n+/g, "");
    return settings.store.pronounsFormat === PronounsFormat.Lowercase ? pronouns?.toLowerCase() : pronouns;
}
