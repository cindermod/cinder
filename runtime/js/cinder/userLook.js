// How a person looks to everybody, by id: names, avatar, decoration, name style, nameplate, server tag, banner and,
// if Discord gives it, their profile.
//
// The basis is GET /users/:id, which Discord can refuse to Phoenix (403, code 40001) for somebody this account shares
// nothing with. GET /users/:id/profile is an extra: Discord may refuse it for strangers, and nothing here depends on it.
// Both go through Phoenix's own client (cinder/rest) and only when somebody asks. cinder/lookups.js says how often and how fast:
// one after the other, each remembered for 10 minutes in memory, and nobody for a while after a refusal.
import { RestAPI } from "cinder/rest";
import { asUser, UserStore } from "cinder/stores";
import { IconUtils } from "cinder/iconUtils";

const KEPT = 600_000, MOST = 500;
const C = globalThis.__cinder;
const profiles = new Map();   // id -> { at, value }, until the next account switch
let cachedGeneration;
function current(gen) {
    if (gen !== C.accountGeneration() || !C.accountCertain()) return false;
    if (cachedGeneration !== gen) {
        profiles.clear();
        cachedGeneration = gen;
    }
    return true;
}

// The answer has what Discord's user objects have (getAvatarURL ...), but doesn't go into the user store: ValidUser
// takes who isn't in there for unknown.
export const fetchUser = id => RestAPI.get({ url: `/users/${id}` }).then(r => asUser(r.body));

const date = text => text ? new Date(text) : null;

// Discord's answer as its web client keeps it (Vencord's UserProfile).
function profileOf(id, body, fetchStartedAt) {
    const p = body?.user_profile ?? {}, effect = p.profile_effect ?? null;
    return {
        userId: id,
        banner: p.banner ?? body?.user?.banner ?? null,
        accentColor: p.accent_color ?? null,
        themeColors: p.theme_colors ?? undefined,
        bio: p.bio ?? "",
        pronouns: p.pronouns ?? "",
        badges: body?.badges ?? [],
        collectibles: [],
        popoutAnimationParticleType: p.popout_animation_particle_type ?? null,
        profileEffect: effect && { ...effect, skuId: effect.sku_id ?? effect.id },
        profileEffectId: effect?.id,
        profileEffectExpiresAt: effect?.expires_at ?? undefined,
        premiumType: body?.premium_type ?? undefined,
        premiumSince: date(body?.premium_since),
        premiumGuildSince: date(body?.premium_guild_since),
        legacyUsername: body?.legacy_username ?? undefined,
        connectedAccounts: body?.connected_accounts ?? [],
        applicationRoleConnections: body?.application_role_connections ?? [],
        application: null,
        fetchStartedAt,
        fetchEndedAt: Date.now(),
    };
}

// Vencord's fetchUserProfile(id, options), but undefined where Vencord's throws: no profile is nothing unusual.
// clicked: a person asked for this one just now, not Cinder or a plugin by itself (cinder/lookups.js).
export async function fetchUserProfile(id, options, { clicked = false } = {}) {
    const gen = C.accountGeneration(), key = String(id), started = Date.now();
    let body;
    try {
        ({ body } = await RestAPI.get({
            url: `/users/${id}/profile`,
            query: { with_mutual_guilds: false, with_mutual_friends_count: false, ...options },
            clicked,
        }));
    } catch { return undefined; }
    if (!current(gen)) return undefined;
    const value = profileOf(String(id), body, started);
    profiles.delete(key);
    profiles.set(key, { at: Date.now(), value });
    if (profiles.size > MOST) profiles.delete(profiles.keys().next().value);
    return value;
}

// Only the profiles asked for with fetchUserProfile; those Discord loads for itself aren't in here.
export const UserProfileStore = {
    getUserProfile(id) {
        if (!current(C.accountGeneration())) return undefined;
        const hit = profiles.get(String(id));
        return hit && Date.now() - hit.at < KEPT ? hit.value : undefined;
    },
    getGuildMemberProfile: () => null,
    addChangeListener() { }, removeChangeListener() { },
};

// Somebody the store knows from a message or a member list can be there without some of it.
const complete = user => !!user?.username && [user.banner, user.avatar_decoration_data, user.display_name_styles, user.primary_guild].every(v => v !== undefined);

/**
 * All of a person's look in one object, or undefined when Discord doesn't know the id or can't be asked now. Never throws.
 * What somebody doesn't have is null. The names are those of Vencord's User; `...URL` are pictures on Discord's CDN.
 * profile: true also asks for the profile (pronouns, bio, themeColors, profileEffect, badges); it stays undefined when Discord
 * refuses it.
 * @param {string} id
 * @param {{ profile?: boolean, size?: number }} [options]
 */
export async function fetchUserLook(id, { profile = false, size = 128 } = {}) {
    id = String(id);
    if (!/^\d{1,20}$/.test(id)) return undefined;
    const gen = C.accountGeneration();
    const known = UserStore.getUser(id);
    const user = complete(known) ? known : await fetchUser(id).catch(() => known);
    // A rejected lookup can also mean the account changed. Never reuse
    // the old store entry or start the optional request for the next account.
    if (!user?.username || !current(gen)) return undefined;
    const details = profile ? await fetchUserProfile(id) : undefined;
    if (profile && !current(gen)) return undefined;
    const { avatarDecorationData = null, displayNameStyles, nameplate, primaryGuild } = user;
    const tag = primaryGuild?.identityEnabled && primaryGuild.tag ? primaryGuild : null;
    return {
        id, user,
        username: user.username,
        globalName: user.globalName ?? null,
        displayName: displayNameOf(user),
        avatarURL: IconUtils.getUserAvatarURL(user, false, size),
        animatedAvatarURL: IconUtils.isAnimatedIconHash(user.avatar) ? IconUtils.getUserAvatarURL(user, true, size) : null,
        avatarDecorationData,
        avatarDecorationURL: IconUtils.getAvatarDecorationURL({ avatarDecoration: avatarDecorationData, size }),
        displayNameStyles,
        nameplate,
        nameplateURL: nameplate?.asset ? `https://cdn.discordapp.com/assets/collectibles/${nameplate.asset}static.png` : null,
        primaryGuild: tag,
        primaryGuildBadgeURL: tag?.badge ? `https://cdn.discordapp.com/guild-tag-badges/${tag.identityGuildId}/${tag.badge}.png` : null,
        bannerURL: IconUtils.getUserBannerURL({ id, banner: user.banner }) ?? null,
        accentColor: user.accent_color ?? null,
        profile: details,
    };
}

export const displayNameOf = user => user.globalName?.trim() || user.username;
