// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * The pronouns of Discord's UserProfileStore, which is not on Cinder: kept from the profiles Discord
 * fetches itself, as its store keeps them (USER_PROFILE_FETCH_SUCCESS and, for your own profile,
 * USER_PROFILE_UPDATE_SUCCESS). No profile is fetched for this plugin. Names that are on screen are
 * drawn again when somebody's pronouns are new, as Discord's store tells its users.
 */

declare const __native: { decorationsChanged?(): void; };

const userProfiles = new Map<string, { pronouns: string; }>();
const guildMemberProfiles = new Map<string, Map<string, { pronouns: string; }>>();

export const ProfilePronouns = {
    getUserProfile: (userId: string) => userProfiles.get(userId),
    getGuildMemberProfile: (userId: string, guildId?: string | null) =>
        guildId == null ? null : guildMemberProfiles.get(userId)?.get(guildId) ?? null,
};

function keep(kept: Map<string, { pronouns: string; }>, id: string, profile: { pronouns: string; }) {
    const isNew = (kept.get(id)?.pronouns || "") !== (profile.pronouns || "");
    kept.set(id, profile);
    if (isNew) __native.decorationsChanged?.();
}

// GET /users/:id/profile, as USER_PROFILE_FETCH_SUCCESS stores it.
export function profileFetched(profile: any) {
    const userId = profile?.user?.id;
    if (!userId) return;
    keep(userProfiles, userId, { pronouns: profile.user_profile?.pronouns ?? "" });
    const member = profile.guild_member_profile;
    if (member != null && member.guild_id != null) {
        let byGuild = guildMemberProfiles.get(userId);
        if (!byGuild) guildMemberProfiles.set(userId, byGuild = new Map());
        keep(byGuild, member.guild_id, { pronouns: member.pronouns });
    }
}

// Your own profile saved, as USER_PROFILE_UPDATE_SUCCESS updates it: only a profile already kept.
export function profileSaved(userId: string, guildId: string | null, profile: any) {
    if (!profile || typeof profile !== "object" || !("pronouns" in profile)) return;
    if (guildId == null) {
        const kept = userProfiles.get(userId);
        if (kept) keep(userProfiles, userId, { ...kept, pronouns: profile.pronouns });
    } else {
        const byGuild = guildMemberProfiles.get(userId);
        const kept = byGuild?.get(guildId);
        if (byGuild && kept) keep(byGuild, guildId, { ...kept, pronouns: profile.pronouns });
    }
}

// LOGOUT and switching accounts empty Discord's store.
export function clearProfiles() {
    userProfiles.clear();
    guildMemberProfiles.clear();
}
