// How a person looks to everybody, by id: names, avatar, decoration, name style, nameplate, server tag, banner and,
// if Discord gives it, their profile.
//
// The basis is GET /users/:id, which needs neither a friend nor a shared server. GET /users/:id/profile is an
// extra: Discord may refuse it for strangers, and nothing here depends on it.
// Both go through Phoenix's own client (cinder/rest) and only when somebody asks. Each is asked for once per person and
// 10 minutes, and kept in memory only. A refusal is remembered as well; no connection or a rate limit isn't, and
// nothing here asks again by itself.
import { RestAPI } from "cinder/rest";
import { asUser, UserStore } from "cinder/stores";
import { IconUtils } from "cinder/iconUtils";

const KEPT = 600_000, MOST = 2000;
const answers = new Map();   // key -> { at, promise, value }
// Discord's no. Not one: signed out, timed out, too many requests.
const refused = e => e?.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);

function once(key, ask) {
    const hit = answers.get(key);
    if (hit && Date.now() - hit.at < KEPT) return hit.promise;
    const entry = { at: Date.now(), promise: undefined, value: undefined };
    entry.promise = ask().then(value => entry.value = value, e => {
        if (!refused(e) && answers.get(key) === entry) answers.delete(key);
        throw e;
    });
    entry.promise.catch(() => { });
    answers.delete(key);
    answers.set(key, entry);
    if (answers.size > MOST) answers.delete(answers.keys().next().value);
    return entry.promise;
}

// The answer has what Discord's user objects have (getAvatarURL ...), but doesn't go into the user store: ValidUser
// takes who isn't in there for unknown.
export const fetchUser = id => once(String(id), () => RestAPI.get({ url: `/users/${id}` }).then(r => asUser(r.body)));

// What one account may see of a profile another may not.
const profileKey = id => `${UserStore.getCurrentUser()?.id ?? ""}:${id}`;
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
export function fetchUserProfile(id, options) {
    const started = Date.now();
    return once(profileKey(id), () => RestAPI.get({
        url: `/users/${id}/profile`,
        query: { with_mutual_guilds: false, with_mutual_friends_count: false, ...options },
    }).then(r => profileOf(String(id), r.body, started))).catch(() => undefined);
}

// Only the profiles asked for with fetchUserProfile; those Discord loads for itself aren't in here.
export const UserProfileStore = {
    getUserProfile(id) {
        const hit = answers.get(profileKey(id));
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
    const known = UserStore.getUser(id);
    const user = complete(known) ? known : await fetchUser(id).catch(() => known);
    if (!user?.username) return undefined;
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
        profile: profile ? await fetchUserProfile(id) : undefined,
    };
}

export const displayNameOf = user => user.globalName?.trim() || user.username;
