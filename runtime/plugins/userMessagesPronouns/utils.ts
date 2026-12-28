/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ProfilePronouns as UserProfileStore } from "./profiles";
import { PronounsFormat, settings } from "./settings";

// Vencord: a useStateFromStores hook; Cinder asks again each time Phoenix draws the header.
export function useFormattedPronouns(id: string, guildId?: string | null) {
    // A header can belong to a different channel than the one currently selected.
    const member = UserProfileStore.getGuildMemberProfile(id, guildId);
    const pronouns = (member?.pronouns || UserProfileStore.getUserProfile(id)?.pronouns)?.trim().replace(/\n+/g, "");
    return settings.store.pronounsFormat === PronounsFormat.Lowercase ? pronouns?.toLowerCase() : pronouns;
}
