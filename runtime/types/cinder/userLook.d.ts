import type { AvatarDecorationData, DisplayNameStyles, Nameplate, User, UserPrimaryGuild } from "@vencord/discord-types";

/** What somebody wrote and chose on their profile. */
export interface UserProfile {
    userId: string;
    /** `""` without one. */
    bio: string;
    /** `""` without any. */
    pronouns: string;
    banner: string | null;
    accentColor: number | null;
    themeColors: number[] | undefined;
    badges: { id: string; description: string; icon: string; link?: string; }[];
    profileEffect: { skuId: string; [field: string]: any; } | null;
    profileEffectId: string | undefined;
    profileEffectExpiresAt: number | undefined;
    popoutAnimationParticleType: any;
    premiumType: number | undefined;
    premiumSince: Date | null;
    premiumGuildSince: Date | null;
    legacyUsername: string | undefined;
    connectedAccounts: { type: string; id: string; name: string; verified: boolean; [field: string]: any; }[];
    applicationRoleConnections: any[];
    /** Always empty on Cinder. */
    collectibles: never[];
    /** Always `null` on Cinder. */
    application: null;
    /** In milliseconds, as `Date.now()`. */
    fetchStartedAt: number;
    fetchEndedAt: number;
}

/** What everybody can see of a person. What somebody doesn't have is `null`. */
export interface UserLook {
    id: string;
    user: User;
    username: string;
    globalName: string | null;
    /** The name that Discord shows. */
    displayName: string;
    avatarURL: string;
    /** `null` when the picture doesn't move. */
    animatedAvatarURL: string | null;
    avatarDecorationData: AvatarDecorationData | null;
    avatarDecorationURL: string | null;
    displayNameStyles: DisplayNameStyles | null;
    nameplate: Nameplate | null;
    nameplateURL: string | null;
    /** The server tag that the person shows. */
    primaryGuild: UserPrimaryGuild | null;
    primaryGuildBadgeURL: string | null;
    bannerURL: string | null;
    accentColor: number | null;
    /** Only with `profile: true`, and only if Discord gives it. */
    profile: UserProfile | undefined;
}

/**
 * What everybody can see of a person, also of somebody you share nothing with. It may ask Discord, and remembers the answer
 * for 10 minutes. `undefined`: Discord doesn't know the id, or can't be asked now. It never fails.
 * @example
 * const look = await fetchUserLook("100000000000000001");
 * if (look) showToast(look.displayName);
 */
export function fetchUserLook(id: string, options?: {
    /** Asks for the profile too: bio, pronouns, colours, badges. Discord refuses it for many people. */
    profile?: boolean;
    /** Of the pictures, 128 if you leave it out. */
    size?: number;
}): Promise<UserLook | undefined>;
/** Asks Discord for somebody's profile. `undefined` if it refuses, as it does for many people you share nothing with. */
export function fetchUserProfile(id: string, options?: Record<string, unknown>,
    /** clicked: a person asked for this one just now. It may then be asked for once while Cinder asks for nobody after a refusal. */
    asked?: { clicked?: boolean; }): Promise<UserProfile | undefined>;
/** The profiles that `fetchUserProfile()` got in the last 10 minutes. It never asks Discord and never tells of changes. */
export const UserProfileStore: {
    getUserProfile(id: string): UserProfile | undefined;
    /** Always `null`: Cinder doesn't have profiles for one server. */
    getGuildMemberProfile(userId?: string, guildId?: string): null;
    /** Does nothing. */
    addChangeListener(listener?: () => void): void;
    /** Does nothing. */
    removeChangeListener(listener?: () => void): void;
};
/** The name that Discord shows for a person. */
export function displayNameOf(user: { username: string; globalName?: string | null; }): string;
/** Cinder's own use: `UserUtils.getUser()` asks only for people that aren't known yet. */
export function fetchUser(id: string): Promise<User>;
