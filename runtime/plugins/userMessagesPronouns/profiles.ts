/*
 * The pronouns of Discord's UserProfileStore, which is not on Cinder: kept from the profiles Discord
 * fetches itself, as its store keeps them (USER_PROFILE_FETCH_SUCCESS and, for your own profile,
 * USER_PROFILE_UPDATE_SUCCESS). No profile is fetched for this plugin.
 */

import { requestRedraw } from "@utils/misc";

const userProfiles = new Map<string, { pronouns: string; }>();
const guildMemberProfiles = new Map<string, Map<string, { pronouns: string; }>>();

export const ProfilePronouns = {
    getUserProfile: (userId: string) => userProfiles.get(userId),
    getGuildMemberProfile: (userId: string, guildId?: string | null) =>
        guildId == null ? null : guildMemberProfiles.get(userId)?.get(guildId) ?? null,
};

// GET /users/:id/profile, as USER_PROFILE_FETCH_SUCCESS stores it.
export function profileFetched(profile: any) {
    const userId = profile?.user?.id;
    if (!userId) return;
    userProfiles.set(userId, { pronouns: profile.user_profile?.pronouns ?? "" });
    requestRedraw("text.messageHeader");
    const member = profile.guild_member_profile;
    if (member != null && member.guild_id != null) {
        let byGuild = guildMemberProfiles.get(userId);
        if (!byGuild) guildMemberProfiles.set(userId, byGuild = new Map());
        byGuild.set(member.guild_id, { pronouns: member.pronouns });
    }
}

// Your own profile saved, as USER_PROFILE_UPDATE_SUCCESS updates it: only a profile already kept.
export function profileSaved(userId: string, guildId: string | null, profile: any) {
    if (!profile || typeof profile !== "object" || !("pronouns" in profile)) return;
    requestRedraw("text.messageHeader");
    if (guildId == null) {
        const kept = userProfiles.get(userId);
        if (kept) userProfiles.set(userId, { ...kept, pronouns: profile.pronouns });
    } else {
        const byGuild = guildMemberProfiles.get(userId);
        const kept = byGuild?.get(guildId);
        if (byGuild && kept) byGuild.set(guildId, { ...kept, pronouns: profile.pronouns });
    }
}

// LOGOUT and switching accounts empty Discord's store.
export function clearProfiles() {
    userProfiles.clear();
    guildMemberProfiles.clear();
}
