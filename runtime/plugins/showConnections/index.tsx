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

// Discord's connection platforms: display name and profile URL (Vencord: Discord's platforms module).
const platforms: Record<string, { name: string; url?(c: ConnectedAccount): string | undefined; }> = {
    amazonmusic: { name: "Amazon Music" },
    battlenet: { name: "Battle.net" },
    bluesky: { name: "Bluesky", url: c => `https://bsky.app/profile/${c.name}` },
    bungie: { name: "Bungie.net" },
    crunchyroll: { name: "Crunchyroll" },
    domain: { name: "Domain", url: c => `https://${c.name}` },
    ebay: { name: "eBay", url: c => `https://www.ebay.com/usr/${encodeURIComponent(c.name)}` },
    epicgames: { name: "Epic Games" },
    facebook: { name: "Facebook" },
    github: { name: "GitHub", url: c => `https://github.com/${encodeURIComponent(c.name)}` },
    instagram: { name: "Instagram", url: c => `https://www.instagram.com/${encodeURIComponent(c.name)}` },
    leagueoflegends: { name: "League of Legends" },
    mastodon: {
        name: "Mastodon", url: c => {
            const [user, host] = c.name.replace(/^@/, "").split("@");
            return host ? `https://${host}/@${user}` : undefined;
        }
    },
    paypal: { name: "PayPal" },
    playstation: { name: "PlayStation Network" },
    "playstation-stg": { name: "PlayStation Network" },
    reddit: { name: "Reddit", url: c => `https://www.reddit.com/u/${encodeURIComponent(c.name)}` },
    riotgames: { name: "Riot Games" },
    roblox: { name: "Roblox", url: c => `https://www.roblox.com/users/${c.id}/profile` },
    skype: { name: "Skype" },
    soundcloud: { name: "SoundCloud" },
    spotify: { name: "Spotify", url: c => `https://open.spotify.com/user/${encodeURIComponent(c.id)}` },
    steam: { name: "Steam", url: c => `https://steamcommunity.com/profiles/${c.id}` },
    tiktok: { name: "TikTok", url: c => `https://www.tiktok.com/@${encodeURIComponent(c.name)}` },
    twitch: { name: "Twitch", url: c => `https://www.twitch.tv/${encodeURIComponent(c.name)}` },
    twitter: { name: "X", url: c => `https://x.com/${encodeURIComponent(c.name)}` },
    xbox: { name: "Xbox" },
    youtube: { name: "YouTube", url: c => `https://www.youtube.com/channel/${c.id}` },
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
