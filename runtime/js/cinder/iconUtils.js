// Discord's IconUtils, as its web client builds the addresses of pictures: every one on Discord's own CDN.
const CDN = "https://cdn.discordapp.com";
const SIZES = [16, 20, 22, 24, 28, 32, 40, 44, 48, 56, 60, 64, 80, 96, 100, 128, 160, 240, 256, 300, 320, 480, 512, 600, 640, 1024, 1280, 1536, 2048, 3072, 4096];
const DEFAULT_GROUP_DM_AVATARS = ["/assets/b8c21efe7946ee22.png", "/assets/d2381e46ddd9af79.png", "/assets/f06f874912a9a404.png", "/assets/84ada88a442f014d.png", "/assets/adc958faf2495e83.png", "/assets/e8a3e602806eb4e0.png", "/assets/2ccd0ae2e8934844.png", "/assets/95fad9fee060f9ae.png"];
const DEFAULT_AVATAR_COUNT = 6;

const isAnimatedHash = hash => hash != null && hash.startsWith("a_");
const mediaSize = size => SIZES.find(s => size <= s) ?? SIZES[SIZES.length - 1];
const query = params => Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

// The web client's CDN URL builder: a still image is JPG, sent as WebP where WebP is supported.
/** @param {{ path: string, id: string, hash?: string | null, size?: number, canAnimate?: boolean, canWebP?: boolean }} from */
function cdnURL({ path, id, hash, size, canAnimate = false, canWebP = true }) {
    if (id == null || hash == null) return;
    const animated = canAnimate && isAnimatedHash(hash);
    const format = canWebP ? "webp" : animated ? "gif" : "png";
    /** @type {Record<string, any>} */
    const params = {};
    if (size != null) params.size = mediaSize(size);
    if (format === "webp" && animated) params.animated = true;
    return `${CDN}/${path}/${id}/${hash}.${format}?${query(params)}`;
}

export const IconUtils = {
    getUserAvatarURL(user, canAnimate = false, size = 128, canWebP = true) {
        return cdnURL({ path: "avatars", id: user.id, hash: user.avatar, size, canAnimate, canWebP }) ?? IconUtils.getDefaultAvatarURL(user.id, user.discriminator);
    },
    getDefaultAvatarURL(id, discriminator) {
        const discrim = parseInt(discriminator ?? "", 10) || 0;
        const index = discrim > 0 ? discrim % 5 : Number((BigInt(id) >> 22n) % BigInt(DEFAULT_AVATAR_COUNT));
        return `${CDN}/embed/avatars/${index}.png`;
    },
    /** @param {{ guildId: string, userId: string, avatar: string, canAnimate?: boolean, size?: number }} from */
    getGuildMemberAvatarURLSimple({ guildId, userId, avatar, canAnimate = false, size = 128 }) {
        const animated = canAnimate && isAnimatedHash(avatar);
        return `${CDN}/guilds/${guildId}/users/${userId}/avatars/${avatar}.webp?${query(animated ? { size: mediaSize(size), animated: true } : { size: mediaSize(size) })}`;
    },
    /** @param {{ avatarDecoration: any, size?: number, canAnimate?: boolean }} from */
    getAvatarDecorationURL({ avatarDecoration, size = 70, canAnimate = false }) {
        if (avatarDecoration == null) return null;
        const expiresAt = avatarDecoration.expiresAt ?? avatarDecoration.expires_at;
        if (expiresAt != null && expiresAt * 1000 < Date.now()) return null;
        const skuId = avatarDecoration.skuId ?? avatarDecoration.sku_id;
        if (skuId != null) return `${CDN}/media/v1/collectibles-shop/${skuId}/${canAnimate ? "animated" : "static"}`;
        if (avatarDecoration.asset == null) return null;
        return `${CDN}/avatar-decoration-presets/${avatarDecoration.asset}.png?${query({ size: mediaSize(size), passthrough: canAnimate })}`;
    },
    /** @param {{ id: string, icon?: string | null, size?: number, canAnimate?: boolean }} from */
    getGuildIconURL({ id, icon, size, canAnimate = false }) {
        return cdnURL({ path: "icons", id, hash: icon, size, canAnimate });
    },
    getGuildBannerURL({ id, banner }, canAnimate = false) {
        if (banner == null) return null;
        const animated = canAnimate && isAnimatedHash(banner);
        return `${CDN}/banners/${id}/${banner}.webp?${query(animated ? { size: mediaSize(360), animated: true } : { size: mediaSize(360) })}`;
    },
    /** @param {{ id: string, banner?: string | null, canAnimate?: boolean, size?: number }} from */
    getUserBannerURL({ id, banner, canAnimate = false, size = 480 }) {
        return cdnURL({ path: "banners", id, hash: banner, size, canAnimate });
    },
    /** @param {{ guildId: string, id: string, banner?: string | null, canAnimate?: boolean, size?: number }} from */
    getGuildMemberBannerURL({ guildId, id, banner, canAnimate = false, size = 480 }) {
        return cdnURL({ path: `guilds/${guildId}/users`, id: `${id}/banners`, hash: banner, size, canAnimate });
    },
    // Discord's builder takes the app icon when given an applicationId; Vencord passes the channel
    // itself, whose field is application_id, so a group DM's own icon is always the one opened.
    getChannelIconURL(channel) {
        const icon = cdnURL({ path: "channel-icons", id: channel.id, hash: channel.icon, canWebP: false });
        if (icon) return icon;
        const timestamp = Number(BigInt(channel.id) >> 22n) + 1420070400000;
        return DEFAULT_GROUP_DM_AVATARS[timestamp % DEFAULT_GROUP_DM_AVATARS.length];
    },
    isAnimatedIconHash: isAnimatedHash,
};
