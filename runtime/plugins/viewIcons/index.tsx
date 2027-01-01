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
import { GuildMemberStore, IconUtils, Menu } from "@webpack/common";
import { requestTracker } from "cinder/accounts";
import { accountCertain, accountGeneration } from "cinder/stores";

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

// Relative asset paths resolve against Discord's web app, as in Vencord (new URL(url, location.href)).
const WEB_APP = "https://discord.com/channels/@me";
const isDefaultAvatar = (url: string) => url.startsWith("https://cdn.discordapp.com/embed/avatars/");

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
    const decorationURL = () => IconUtils.getAvatarDecorationURL({ avatarDecoration, size: 1024, canAnimate: true });

    children.splice(-1, 0, (
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="view-avatar"
                label="View Avatar"
                freshNavAction action={() => openAvatar(IconUtils.getUserAvatarURL(user, true))}
                icon="Image"
            />
            {memberAvatar && (
                <Menu.MenuItem
                    id="view-server-avatar"
                    label="View Server Avatar"
                    freshNavAction action={() => openAvatar(IconUtils.getGuildMemberAvatarURLSimple({
                        userId: user.id,
                        avatar: memberAvatar,
                        guildId: guildId!,
                        canAnimate: true
                    }))}
                    icon="Image"
                />
            )}
            {decorationURL() && (
                <Menu.MenuItem
                    id="view-avatar-decoration"
                    label="View Avatar Decoration"
                    freshNavAction action={() => {
                        // A temporary decoration can expire while the menu is open.
                        const url = decorationURL();
                        if (url) openAvatar(url);
                    }}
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
let account = accountGeneration();   // whose Discord loaded them: another account may not see the same profiles
const requests = requestTracker();   // an answer can come after another account signed in

function kept() {
    if (account !== accountGeneration()) { banners.clear(); account = accountGeneration(); }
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
    const banner = IconUtils.getUserBannerURL({ id: user.id, banner: known.user, canAnimate: true });
    const serverBanner = guildId && IconUtils.getGuildMemberBannerURL({ guildId, id: user.id, banner: known.servers.get(guildId), canAnimate: true });
    if (banner) children.push(
        <Menu.MenuItem id="view-user-banner" label="View Banner" freshNavAction action={() => openUserBanner(banner)} icon="Image" />
    );
    if (serverBanner) children.push(
        <Menu.MenuItem id="view-server-banner" label="View Server Banner" freshNavAction action={() => openUserBanner(serverBanner)} icon="Image" />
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
                    freshNavAction action={() =>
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
                    freshNavAction action={() =>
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
                freshNavAction action={() =>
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
    description: "Open avatars, decorations, banners and icons from user, server and group DM menus.",
    tags: ["Media", "Servers", "Appearance"],
    searchTerms: ["ImageUtilities"],
    dependencies: ["DynamicImageModalAPI"],
    uses: ["image.paint"],

    settings,

    openAvatar,
    openBanner,

    httpRequest: {
        "GET /users/:id/profile"(_body: any, { path }: { path: string; }) { requests.sent(path); },
    },

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status, path }: { status: number; path: string; }) {
            if (!requests.answered(path) || !accountCertain()) return;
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
