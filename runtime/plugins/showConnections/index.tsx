/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShowConnections (Devs.TheKodeToad).
 *
 * Phoenix has no slot in user popouts for Vencord's icon row, so a message's author gets their
 * connected accounts in the message menu: "Connections: GitHub: name ✓" per account. Clicking one
 * opens the account's page, or copies the account name when the platform has no profile URL, as
 * Vencord's icons do. Connections come from the user profiles Phoenix loads (opening a profile)
 * and, for authors whose profile has not been loaded yet, from a "Connections" item that loads it
 * (GET /users/:id/profile, as Discord does) and shows them in a notification.
 * The icon size and spacing settings are kept for Vencord settings compatibility; Phoenix's menu
 * has no icons to size.
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, RestAPI } from "@webpack/common";

const enum Spacing {
    COMPACT,
    COZY,
    ROOMY
}

const settings = definePluginSettings({
    iconSize: {
        type: OptionType.NUMBER,
        description: "Icon size (px)",
        default: 32,
        min: 1
    },
    iconSpacing: {
        type: OptionType.SELECT,
        description: "Icon margin",
        default: Spacing.COZY,
        options: [
            { label: "Compact", value: Spacing.COMPACT },
            { label: "Cozy", value: Spacing.COZY }, // US Spelling :/
            { label: "Roomy", value: Spacing.ROOMY }
        ]
    }
});

interface ConnectedAccount { type: string; id: string; name: string; verified?: boolean; }

// Discord's connection platforms (its platforms module, which Vencord uses): name and
// getPlatformUserUrl, as in Discord's web client of Dec 2026.
const e = encodeURIComponent;
const platforms: Record<string, { name: string; url?(c: ConnectedAccount): string | undefined; }> = {
    twitch: { name: "Twitch", url: c => `https://www.twitch.tv/${e(c.name)}` },
    youtube: { name: "YouTube", url: c => `https://www.youtube.com/channel/${e(c.id)}` },
    battlenet: { name: "Battle.net" },
    bluesky: { name: "Bluesky", url: c => `https://bsky.app/profile/${e(c.id).replaceAll("%3A", ":")}` },
    bungie: { name: "Bungie.net" },
    skype: { name: "Skype", url: c => `skype:${e(c.id)}?userinfo` },
    leagueoflegends: { name: "League of Legends" },
    steam: { name: "Steam", url: c => `https://steamcommunity.com/profiles/${e(c.id)}` },
    reddit: { name: "Reddit", url: c => `https://www.reddit.com/u/${e(c.name)}` },
    facebook: { name: "Facebook" },
    twitter_legacy: { name: "Twitter", url: c => `https://twitter.com/${e(c.name)}` },
    twitter: { name: "X", url: c => `https://x.com/${e(c.name)}` },
    spotify: { name: "Spotify", url: c => `https://open.spotify.com/user/${e(c.id)}` },
    xbox: { name: "Xbox" },
    samsung: { name: "Samsung Galaxy" },
    github: { name: "GitHub", url: c => `https://github.com/${e(c.name)}` },
    playstation: { name: "PlayStation Network" },
    "playstation-stg": { name: "PlayStation Network (Staging)" },
    epicgames: { name: "Epic Games" },
    riotgames: { name: "Riot Games" },
    roblox: { name: "Roblox", url: c => `https://roblox.com/users/${e(c.id)}/profile` },
    paypal: { name: "PayPal" },
    ebay: { name: "eBay", url: c => `https://www.ebay.com/usr/${e(c.name)}` },
    tiktok: { name: "TikTok", url: c => `https://www.tiktok.com/@${e(c.name)}` },
    instagram: { name: "Instagram", url: c => `https://www.instagram.com/${e(c.name)}` },
    letterboxd: { name: "Letterboxd", url: c => `https://letterboxd.com/${e(c.name)}/` },
    mastodon: { name: "Mastodon", url: c => c.id },
    crunchyroll: { name: "Crunchyroll" },
    domain: { name: "Domain", url: c => `https://${c.id}/` },
    "amazon-music": { name: "Amazon Music" },
    meta_quest_or_horizon: { name: "Meta Quest" },
};
const platformOf = (type: string) => platforms[type] ?? { name: type.charAt(0).toUpperCase() + type.slice(1) };

// userId -> connected accounts, from profiles Phoenix (or this plugin) loaded.
const connectionsCache = new Map<string, ConnectedAccount[]>();
function remember(userId: string, accounts: any) {
    if (!userId || !Array.isArray(accounts)) return;
    connectionsCache.delete(userId);
    connectionsCache.set(userId, accounts);
    if (connectionsCache.size > 500) connectionsCache.delete(connectionsCache.keys().next().value!);
}

const label = (c: ConnectedAccount) => `${platformOf(c.type).name}: ${c.name}${c.verified ? " ✓" : ""}`;

function openConnection(connection: ConnectedAccount) {
    const url = platformOf(connection.type).url?.(connection);
    if (url) open(url);
    else copyWithToast(connection.name);
}

async function loadConnections(userId: string) {
    try {
        const { body } = await RestAPI.get({ url: `/users/${userId}/profile` });
        remember(userId, body?.connected_accounts);
        const accounts = connectionsCache.get(userId) ?? [];
        showNotification({
            title: "Connections",
            body: accounts.length ? accounts.map(label).join("\n") : "No connected accounts",
        });
    } catch {
        showNotification({ title: "Connections", body: "Could not load this user's profile" });
    }
}

export default definePlugin({
    name: "ShowConnections",
    description: "Show connected accounts in user popouts and the DM sidebar",
    requires: ["menu.message", ["http.response", "rest"]],   // shown in the menu, from a profile that Discord or this plugin loads
    tags: ["Friends", "Appearance"],
    authors: [Devs.TheKodeToad],
    settings,

    stop() {
        connectionsCache.clear();
    },

    httpResponse: {
        "GET /users/:id/profile"(body: any, { path, status }: { path: string; status: number; }) {
            if (status === 200 && body && typeof body === "object")
                remember(body.user?.id ?? path.split("/")[2], body.connected_accounts);
        },
    },

    contextMenus: {
        message(children, { message }) {
            const user = message?.author;
            if (!user?.id || message.webhook_id) return;

            const connections = connectionsCache.get(user.id);
            if (!connections) {
                children.push(<Menu.MenuItem id="vc-sc-load" label="Connections" icon="Link" action={() => loadConnections(user.id)} />);
                return;
            }
            if (!connections.length) return;

            children.push(
                <Menu.MenuItem id="vc-sc-connections" label="Connections">
                    {connections.map((c, i) => (
                        <Menu.MenuItem
                            id={`vc-sc-${i}`}
                            label={label(c)}
                            icon={platformOf(c.type).url?.(c) ? "LinkExternalSmall" : "Copy"}
                            action={() => openConnection(c)}
                        />
                    ))}
                </Menu.MenuItem>
            );
        },
    },
});
