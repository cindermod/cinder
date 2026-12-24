/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ViewIcons (Devs.Ven, TheKodeToad, Nuckyz, nyx).
 * The View Avatar / Server Avatar / Avatar Decoration, server View Icon / Banner and group DM
 * View Icon menu items, opening the image as Vencord's openImage does (format and size settings,
 * "Open in Browser" at 4096).
 *
 * Discord's IconUtils is not on Cinder: the URL builders below are the web client's own
 * (getUserAvatarURL, getGuildMemberAvatarURLSimple, getAvatarDecorationURL, getGuildIconURL,
 * getGuildBannerURL, getChannelIconURL), as it runs on desktop: CDN host cdn.discordapp.com,
 * WebP supported, pixel ratio 1. Default avatars come from the CDN's embed/avatars (the web
 * client's are its own /assets files) and keep PNG, as Vencord keeps them.
 *
 * A profile's "..." menu has the user's pictures too, with View Banner and View Server Banner, in
 * place of clicking the avatar or the banner there (Vencord patches Discord's components; Cinder
 * does not). The banners come from the profile Discord itself loads to show it.
 * Not ported: clicking avatars, banners and DM icons to open them, and the profile editor's avatar
 * menu (no such menu on Phoenix).
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { openImageModal } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, Guild, User } from "@vencord/discord-types";
import { GuildMemberStore, Menu, UserStore } from "@webpack/common";

interface UserContextProps {
    channel: Channel;
    guildId?: string;
    user: User;
}

interface GuildContextProps {
    guild?: Guild;
}

interface GroupDMContextProps {
    channel: Channel;
}

const settings = definePluginSettings({
    format: {
        type: OptionType.SELECT,
        description: "Choose the image format to use for non-animated images. Animated images will always use .webp",
        options: [
            {
                label: "webp",
                value: "webp",
                default: true
            },
            {
                label: "png",
                value: "png",
            },
            {
                label: "jpg",
                value: "jpg",
            }
        ]
    },
    imgSize: {
        type: OptionType.SELECT,
        displayName: "Image Size",
        description: "The image size to use",
        options: ["128", "256", "512", "1024", "2048", "4096"].map(n => ({ label: n, value: n, default: n === "1024" }))
    }
});

// ---- Discord's IconUtils, as the web client builds the URLs --------------------------------------
const CDN = "https://cdn.discordapp.com";
// Relative asset paths resolve against Discord's web app, as in Vencord (new URL(url, location.href)).
const WEB_APP = "https://discord.com/channels/@me";
const SIZES = [16, 20, 22, 24, 28, 32, 40, 44, 48, 56, 60, 64, 80, 96, 100, 128, 160, 240, 256, 300, 320, 480, 512, 600, 640, 1024, 1280, 1536, 2048, 3072, 4096];
const DEFAULT_GROUP_DM_AVATARS = ["/assets/b8c21efe7946ee22.png", "/assets/d2381e46ddd9af79.png", "/assets/f06f874912a9a404.png", "/assets/84ada88a442f014d.png", "/assets/adc958faf2495e83.png", "/assets/e8a3e602806eb4e0.png", "/assets/2ccd0ae2e8934844.png", "/assets/95fad9fee060f9ae.png"];
const DEFAULT_AVATAR_COUNT = 6;

const isAnimatedHash = (hash?: string | null) => hash != null && hash.startsWith("a_");
const mediaSize = (size: number) => SIZES.find(s => size <= s) ?? SIZES[SIZES.length - 1];
const query = (params: Record<string, string | number | boolean>) =>
    Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

// The web client's CDN URL builder: a still image is JPG, sent as WebP where WebP is supported.
function cdnURL({ path, id, hash, size, canAnimate = false, canWebP = true }: { path: string; id: string; hash?: string | null; size?: number; canAnimate?: boolean; canWebP?: boolean; }) {
    if (id == null || hash == null) return;
    let format = canAnimate && isAnimatedHash(hash) ? (canWebP ? "webp" : "gif") : "jpg";
    if (format === "jpg") format = canWebP ? "webp" : "png";
    const params: Record<string, string | number | boolean> = {};
    if (size != null) params.size = mediaSize(size);
    if (format === "webp" && canAnimate && isAnimatedHash(hash)) params.animated = true;
    return `${CDN}/${path}/${id}/${hash}.${format}?${query(params)}`;
}

function defaultAvatarURL(id: string, discriminator?: string) {
    const discrim = parseInt(discriminator ?? "", 10) || 0;
    const index = discrim > 0 ? discrim % 5 : Number((BigInt(id) >> 22n) % BigInt(DEFAULT_AVATAR_COUNT));
    return `${CDN}/embed/avatars/${index}.png`;
}
const isDefaultAvatar = (url: string) => url.startsWith(`${CDN}/embed/avatars/`);

const IconUtils = {
    getUserAvatarURL(user: User, canAnimate = false, size = 128) {
        return cdnURL({ path: "avatars", id: user.id, hash: user.avatar, size, canAnimate }) ?? defaultAvatarURL(user.id, user.discriminator);
    },
    getGuildMemberAvatarURLSimple({ guildId, userId, avatar, canAnimate = false, size = 128 }: { guildId: string; userId: string; avatar: string; canAnimate?: boolean; size?: number; }) {
        const animated = canAnimate && isAnimatedHash(avatar);
        return `${CDN}/guilds/${guildId}/users/${userId}/avatars/${avatar}.webp?${query(animated ? { size: mediaSize(size), animated: true } : { size: mediaSize(size) })}`;
    },
    getAvatarDecorationURL({ avatarDecoration, size = 70, canAnimate = false }: { avatarDecoration: any; size?: number; canAnimate?: boolean; }) {
        if (avatarDecoration == null) return null;
        const expiresAt = avatarDecoration.expiresAt ?? avatarDecoration.expires_at;
        if (expiresAt != null && expiresAt * 1000 < Date.now()) return null;
        const skuId = avatarDecoration.skuId ?? avatarDecoration.sku_id;
        if (skuId != null) return `${CDN}/media/v1/collectibles-shop/${skuId}/${canAnimate ? "animated" : "static"}`;
        if (avatarDecoration.asset == null) return null;
        return `${CDN}/avatar-decoration-presets/${avatarDecoration.asset}.png?${query({ size: mediaSize(size), passthrough: canAnimate })}`;
    },
    getGuildIconURL({ id, icon, size, canAnimate = false }: { id: string; icon?: string | null; size?: number; canAnimate?: boolean; }) {
        return cdnURL({ path: "icons", id, hash: icon, size, canAnimate });
    },
    getGuildBannerURL({ id, banner }: { id: string; banner?: string | null; }, canAnimate = false) {
        if (banner == null) return null;
        const animated = canAnimate && isAnimatedHash(banner);
        return `${CDN}/banners/${id}/${banner}.webp?${query(animated ? { size: mediaSize(360), animated: true } : { size: mediaSize(360) })}`;
    },
    getUserBannerURL({ id, banner }: { id: string; banner?: string | null; }, canAnimate = false) {
        return cdnURL({ path: "banners", id, hash: banner, size: 480, canAnimate });
    },
    getGuildMemberBannerURL({ guildId, id, banner }: { guildId: string; id: string; banner?: string | null; }, canAnimate = false) {
        return cdnURL({ path: `guilds/${guildId}/users`, id: `${id}/banners`, hash: banner, size: 480, canAnimate });
    },
    // Discord's builder takes the app icon when given an applicationId; Vencord passes the channel
    // itself, whose field is application_id, so a group DM's own icon is always the one opened.
    getChannelIconURL(channel: any) {
        const icon = cdnURL({ path: "channel-icons", id: channel.id, hash: channel.icon, canWebP: false });
        if (icon) return icon;
        const timestamp = Number(BigInt(channel.id) >> 22n) + 1420070400000;
        return DEFAULT_GROUP_DM_AVATARS[timestamp % DEFAULT_GROUP_DM_AVATARS.length];
    },
};

// ---- Vencord's ViewIcons -------------------------------------------------------------------------
const openAvatar = (url: string, event?: MouseEvent) => openImage({ url, width: 512, height: 512, event });
// The image window needs the height: a server's banner is 16:9, a user's 17:6.
const openBanner = (url: string, event?: MouseEvent, height = 576) => openImage({ url, width: 1024, height, event });
const openUserBanner = (url: string) => openBanner(url, undefined, 361);

interface OpenImageProps {
    url: string;
    width: number;
    height?: number;
    event?: MouseEvent;
}

function openImage({ url, width, height, event }: OpenImageProps) {
    event?.stopPropagation();
    const u = new URL(url, WEB_APP);

    // Vencord: relative URLs (the web client's default avatars) stay PNG.
    const format = url.startsWith("/") || isDefaultAvatar(url)
        ? "png"
        : u.searchParams.get("animated") === "true"
            ? "webp"
            : settings.store.format;

    u.searchParams.set("size", settings.store.imgSize);
    u.pathname = u.pathname.replace(/\.(png|jpe?g|webp)$/, `.${format}`);
    url = u.toString();

    u.searchParams.set("size", "4096");
    const original = u.toString();

    openImageModal({
        url,
        original,
        width,
        height
    });
}

const UserContext: NavContextMenuPatchCallback = (children, { user, guildId }: UserContextProps) => {
    if (!user) return;
    const memberAvatar = GuildMemberStore.getMember(guildId!, user.id)?.avatar || null;

    const avatarDecoration = user.avatarDecorationData ?? user.avatarDecoration;

    children.splice(-1, 0, (
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="view-avatar"
                label="View Avatar"
                action={() => openAvatar(IconUtils.getUserAvatarURL(user, true))}
                icon="Image"
            />
            {memberAvatar && (
                <Menu.MenuItem
                    id="view-server-avatar"
                    label="View Server Avatar"
                    action={() => openAvatar(IconUtils.getGuildMemberAvatarURLSimple({
                        userId: user.id,
                        avatar: memberAvatar,
                        guildId: guildId!,
                        canAnimate: true
                    }))}
                    icon="Image"
                />
            )}
            {avatarDecoration && (
                <Menu.MenuItem
                    id="view-avatar-decoration"
                    label="View Avatar Decoration"
                    action={() => openAvatar(IconUtils.getAvatarDecorationURL({
                        avatarDecoration,
                        size: 1024,
                        canAnimate: true
                    })!)}
                    icon="Image"
                />
            )}
        </Menu.MenuGroup>
    ));
};

// The banners of the profiles Discord loaded, newest last: users in Cinder's stores have none.
interface Banners { user: string | null; servers: Map<string, string | null>; }
const MAX_PROFILES = 200;
const banners = new Map<string, Banners>();
let account: string | undefined;   // whose Discord loaded them: another account may not see the same profiles

function kept() {
    const me = UserStore.getCurrentUser()?.id;
    if (me !== account) { banners.clear(); account = me; }
    return banners;
}

function keepBanners(body: any) {
    const id = body?.user?.id;
    if (!id) return;
    const now: Banners = { user: body.user.banner ?? null, servers: kept().get(id)?.servers ?? new Map() };
    const member = body.guild_member_profile;
    if (member?.guild_id) now.servers.set(member.guild_id, member.banner ?? null);
    banners.delete(id);
    banners.set(id, now);
    if (banners.size > MAX_PROFILES) banners.delete(banners.keys().next().value!);
}

const ProfileContext: NavContextMenuPatchCallback = (children, props: UserContextProps) => {
    UserContext(children, props);
    const { user, guildId } = props;
    const known = user && kept().get(user.id);
    if (!known) return;
    const banner = IconUtils.getUserBannerURL({ id: user.id, banner: known.user }, true);
    const serverBanner = guildId && IconUtils.getGuildMemberBannerURL({ guildId, id: user.id, banner: known.servers.get(guildId) }, true);
    if (banner) children.push(
        <Menu.MenuItem id="view-user-banner" label="View Banner" action={() => openUserBanner(banner)} icon="Image" />
    );
    if (serverBanner) children.push(
        <Menu.MenuItem id="view-server-banner" label="View Server Banner" action={() => openUserBanner(serverBanner)} icon="Image" />
    );
};

const GuildContext: NavContextMenuPatchCallback = (children, { guild }: GuildContextProps) => {
    if (!guild) return;

    const { id, icon, banner } = guild;
    if (!banner && !icon) return;

    children.splice(-1, 0, (
        <Menu.MenuGroup>
            {icon ? (
                <Menu.MenuItem
                    id="view-icon"
                    label="View Icon"
                    action={() =>
                        openAvatar(IconUtils.getGuildIconURL({
                            id,
                            icon,
                            canAnimate: true
                        })!)
                    }
                    icon="Image"
                />
            ) : null}
            {banner ? (
                <Menu.MenuItem
                    id="view-banner"
                    label="View Banner"
                    action={() =>
                        openBanner(IconUtils.getGuildBannerURL(guild, true)!)
                    }
                    icon="Image"
                />
            ) : null}
        </Menu.MenuGroup>
    ));
};

const GroupDMContext: NavContextMenuPatchCallback = (children, { channel }: GroupDMContextProps) => {
    if (!channel) return;

    children.splice(-1, 0, (
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="view-group-channel-icon"
                label="View Icon"
                action={() =>
                    openAvatar(IconUtils.getChannelIconURL(channel)!)
                }
                icon="Image"
            />
        </Menu.MenuGroup>
    ));
};

export default definePlugin({
    name: "ViewIcons",
    authors: [Devs.Ven, Devs.TheKodeToad, Devs.Nuckyz, Devs.nyx],
    privacy: [],
    security: [],
    description: "Makes avatars and banners in user profiles clickable, adds View Icon/Banner/Avatar Decoration entries in the user, server and group channel context menu.",
    tags: ["Media", "Servers", "Appearance"],
    searchTerms: ["ImageUtilities"],
    dependencies: ["DynamicImageModalAPI"],

    settings,

    openAvatar,
    openBanner,

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status, path }: { status: number; path: string; }) {
            if (status === 200) keepBanners(body);
            // Not to be seen any more: its old banner isn't offered either.
            else if (status === 403 || status === 404) kept().delete(path.split("/")[2]);
        },
    },

    stop() { banners.clear(); },

    contextMenus: {
        "user-context": UserContext,
        "user-profile-actions": ProfileContext,
        "guild-context": GuildContext,
        "gdm-context": GroupDMContext
    },
});
