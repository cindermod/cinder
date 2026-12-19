/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// Cinder: Vencord draws the linked message with Discord's own Embed and ChannelMessage components;
// Phoenix has neither for plugins, so the preview is a message accessory drawn as an embed-like
// card: where the message is ("Server - #channel" / "Direct Message - @name"), its author, time,
// text (mentions and custom emoji shown by name, no other markdown), images and a line per other
// file. Vencord's automod embeds setting picks a smaller card (same rule for "prefer"). Messages not in
// Cinder's store are fetched one at a time (the history around them, as Vencord does) and kept.

import { definePluginSettings } from "@api/Settings";
import { fetchMessage } from "@api/Upload";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Button, ChannelStore, GuildStore, MessageStore, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

const messageLinkRegex = /(?<!<)https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(?:\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})/g;
const tenorRegex = /^https:\/\/(?:www\.)?tenor\.com\//;
const CDN = "https://cdn.discordapp.com";
const LIMIT = 500;   // linked messages kept

const settings = definePluginSettings({
    messageBackgroundColor: {
        description: "Background color for messages in rich embeds",
        type: OptionType.BOOLEAN,
    },
    automodEmbeds: {
        description: "Use automod embeds instead of rich embeds (smaller but less info)",
        type: OptionType.SELECT,
        options: [
            { label: "Always use automod embeds", value: "always" },
            { label: "Prefer automod embeds, but use rich embeds if some content can't be shown", value: "prefer" },
            { label: "Never use automod embeds", value: "never", default: true },
        ],
    },
    listMode: {
        description: "Whether to use ID list as blacklist or whitelist",
        type: OptionType.SELECT,
        options: [
            { label: "Blacklist", value: "blacklist", default: true },
            { label: "Whitelist", value: "whitelist" },
        ],
    },
    idList: {
        displayName: "ID List",
        description: "Guild/channel/user IDs to blacklist or whitelist (separate with comma)",
        type: OptionType.STRING,
        default: "",
        multiline: true,
    },
    clearMessageCache: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => (
            <Button onClick={() => messageCache.clear()}>
                Clear the linked message cache
            </Button>
        ),
    },
});

// "channelId:messageId" -> the linked message once known; null while fetching or when it could not
// be fetched (not retried until the cache is cleared, as in Vencord).
export const messageCache = new Map<string, any>();
const queue: [string, string][] = [];
let fetching = false;

const redraw = () => (globalThis as any).__cinder.uiSchedule?.();

function remember(key: string, message: any) {
    messageCache.delete(key);
    messageCache.set(key, message);
    while (messageCache.size > LIMIT) messageCache.delete(messageCache.keys().next().value!);
}

async function drain() {
    if (fetching) return;
    fetching = true;
    try {
        while (queue.length) {
            const [channelId, messageId] = queue.shift()!;
            const key = `${channelId}:${messageId}`;
            let msg = null;
            try { msg = await fetchMessage(channelId, messageId); } catch { }
            remember(key, msg);
            if (msg) redraw();
        }
    } finally {
        fetching = false;
    }
}

function linkedMessage(channelId: string, messageId: string) {
    const key = `${channelId}:${messageId}`;
    if (messageCache.has(key)) return messageCache.get(key);
    const stored = MessageStore.getMessage(channelId, messageId);
    if (stored) {
        remember(key, stored);
        return stored;
    }
    messageCache.set(key, null);
    queue.unshift([channelId, messageId]);   // newest first, as Vencord's queue
    drain();
    return null;
}

/** The links in a message to embed: at most 5, each message once, only channels you can see. */
export function linksIn(message: any) {
    const out: { channelId: string, messageId: string, channel: any; }[] = [];
    const seen = new Set<string>();
    const { listMode, idList } = settings.store;
    for (const [, channelId, messageId] of String(message?.content ?? "").matchAll(messageLinkRegex)) {
        if (seen.has(messageId) || out.length >= 5) continue;
        seen.add(messageId);
        const channel = ChannelStore.getChannel(channelId);
        if (!channel || (!channel.isPrivate() && !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel))) continue;
        const listed = [channel.guild_id, channelId, message.author?.id].some(id => id && idList.includes(id));
        if (listMode === "blacklist" && listed) continue;
        if (listMode === "whitelist" && !listed) continue;
        out.push({ channelId, messageId, channel });
    }
    return out;
}

const avatarOf = (user: any) => user?.avatar
    ? `${CDN}/avatars/${user.id}/${user.avatar}.png?size=32`
    : `${CDN}/embed/avatars/${user?.id ? Number((BigInt(user.id) >> 22n) % 6n) : 0}.png`;

function where(channel: any): [string, string | undefined] {
    if (channel.isDM()) {
        const user = UserStore.getUser(channel.recipients?.[0]);
        return [`Direct Message - @${user?.globalName ?? user?.username ?? "unknown"}`, user && avatarOf(user)];
    }
    if (channel.isGroupDM())
        return [`Group DM - ${channel.name || "Group"}`, channel.icon ? `${CDN}/channel-icons/${channel.id}/${channel.icon}.png?size=32` : undefined];
    const guild = GuildStore.getGuild(channel.guild_id);
    return [`Server - #${channel.name ?? "unknown"}`, guild?.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.png?size=32` : undefined];
}

// Mentions and custom emoji by name, as Discord shows them; other markdown stays as typed.
export function plainText(content: string, guildId?: string) {
    return content
        .replace(/<@!?(\d+)>/g, (m, id) => {
            const u = UserStore.getUser(id);
            return u ? `@${u.globalName ?? u.username}` : m;
        })
        .replace(/<@&(\d+)>/g, (m, id) => {
            const role = guildId && GuildStore.getRole?.(guildId, id);
            return role ? `@${role.name}` : m;
        })
        .replace(/<#(\d+)>/g, (m, id) => {
            const c = ChannelStore.getChannel(id);
            return c?.name ? `#${c.name}` : m;
        })
        .replace(/<a?(:\w+:)\d+>/g, "$1")
        .replace(/<t:(-?\d+)(?::\w)?>/g, (_, s) => new Date(+s * 1000).toLocaleString());
}

function images(message: any) {
    const out: { url: string, width: number, height: number; }[] = [];
    for (const a of message.attachments ?? [])
        if (a.content_type?.startsWith("image/")) out.push({ url: a.proxy_url ?? a.url, width: a.width, height: a.height });
    for (const e of message.embeds ?? []) {
        if (e.type === "image" && (e.image ?? e.thumbnail)) {
            const i = e.image ?? e.thumbnail;
            out.push({ url: i.proxy_url ?? i.url, width: i.width, height: i.height });
        } else if (e.url && e.type === "gifv" && !tenorRegex.test(e.url) && e.thumbnail) {
            out.push({ url: e.thumbnail.proxy_url ?? e.thumbnail.url, width: e.thumbnail.width, height: e.thumbnail.height });
        }
    }
    return out;
}

function fit(width: number, height: number) {
    if (!width || !height) return { width: 400, height: 300 };
    if (width > height) {
        const w = Math.min(width, 400);
        return { width: w, height: Math.round(height / (width / w)) };
    }
    const h = Math.min(height, 300);
    return { width: Math.round(width / (height / h)), height: h };
}

function noContent(attachments: number, embeds: number) {
    const s = (n: number, what: string) => `${n} ${what}${n !== 1 ? "s" : ""}`;
    if (!attachments && !embeds) return "";
    if (!attachments) return `[no content, ${s(embeds, "embed")}]`;
    if (!embeds) return `[no content, ${s(attachments, "attachment")}]`;
    return `[no content, ${s(attachments, "attachment")} and ${s(embeds, "embed")}]`;
}

// As Vencord: what the small (automod) embed can't show, so "prefer" falls back to the rich one.
export function requiresRichEmbed(message: any) {
    if (message.components?.length) return true;
    if ((message.attachments ?? []).some((a: any) => !a.content_type?.startsWith("image/"))) return true;
    if ((message.embeds ?? []).some((e: any) => e.type !== "image" && (e.type !== "gifv" || tenorRegex.test(e.url ?? "")))) return true;
    return false;
}

export const useAutomod = (message: any, mode = settings.store.automodEmbeds) =>
    mode === "always" || (mode === "prefer" && !requiresRichEmbed(message));

// Files that aren't images: a line each, as Discord's message view lists them.
export function fileLines(message: any): string[] {
    const size = (n: number) => !(n >= 0) ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`;
    return (message.attachments ?? [])
        .filter((a: any) => !a.content_type?.startsWith("image/"))
        .map((a: any) => `\u{1F4CE} ${a.filename || String(a.url ?? "").split("?")[0].split("/").pop() || "file"}${a.size >= 0 ? ` (${size(a.size)})` : ""}`);
}

// The automod embed's look: smaller, the place and author on one line each, a bar on the left.
function AutomodMessage({ message, channel }: { message: any, channel: any; }) {
    const [label, icon] = where(channel);
    const author = UserStore.getUser(message.author?.id) ?? message.author;
    const pics = images(message);
    const text = message.content
        ? plainText(message.content, channel.guild_id)
        : (message.attachments?.length ?? 0) <= pics.length ? "" : noContent(message.attachments?.length ?? 0, message.embeds?.length ?? 0);
    const time = message.timestamp ? new Date(message.timestamp).toLocaleString() : "";
    return (
        // (Cinder's UI draws no borders and has no maxWidth: the bar is a 4 px child, stretched.)
        <div style={{
            display: "flex", flexDirection: "row", alignItems: "stretch", marginTop: 4, borderRadius: 4, width: 400,
            background: "var(--background-secondary)",
        }}>
            <div className="vc-mle-automod-bar" style={{ width: 4, background: "var(--background-modifier-accent)", borderRadius: 4 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
                {icon && <img src={icon} width={14} height={14} style={{ borderRadius: "50%" }} />}
                <span>{label}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                <img src={avatarOf(author)} width={16} height={16} style={{ borderRadius: "50%" }} />
                <span style={{ fontWeight: 600 }}>{author?.globalName ?? author?.username ?? "Unknown"}</span>
                {time && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{time}</span>}
            </div>
            {text && <span style={{ fontSize: 13 }}>{text}</span>}
            {pics.map(p => <img src={p.url} {...fit(p.width, p.height)} style={{ borderRadius: 4 }} />)}
            </div>
        </div>
    );
}

function LinkedMessage({ message, channel }: { message: any, channel: any; }) {
    const [label, icon] = where(channel);
    const author = UserStore.getUser(message.author?.id) ?? message.author;
    const pics = images(message);
    const files = fileLines(message);
    // No text: the placeholder only when nothing below shows what the message has (the files are listed).
    const text = message.content
        ? plainText(message.content, channel.guild_id)
        : (message.attachments?.length ?? 0) <= pics.length || files.length ? "" : noContent(message.attachments?.length ?? 0, message.embeds?.length ?? 0);
    const time = message.timestamp ? new Date(message.timestamp).toLocaleString() : "";
    return (
        <div style={{
            display: "flex", flexDirection: "column", gap: 6, padding: 10, marginTop: 4, borderRadius: 4, width: 432,
            background: settings.store.messageBackgroundColor ? "var(--background-base-lower)" : "var(--background-secondary)",
        }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
                {icon && <img src={icon} width={16} height={16} style={{ borderRadius: "50%" }} />}
                <span>{label}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <img src={avatarOf(author)} width={20} height={20} style={{ borderRadius: "50%" }} />
                <span style={{ fontWeight: 600 }}>{author?.globalName ?? author?.username ?? "Unknown"}</span>
                {time && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{time}</span>}
            </div>
            {text && <span>{text}</span>}
            {pics.map(p => <img src={p.url} {...fit(p.width, p.height)} style={{ borderRadius: 4 }} />)}
            {files.map(f => <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{f}</span>)}
        </div>
    );
}

function Accessory({ message }: { message: any; }) {
    const cards = [] as any[];
    for (const { channelId, messageId, channel } of linksIn(message)) {
        const linked = linkedMessage(channelId, messageId);
        if (linked) cards.push(useAutomod(linked)
            ? <AutomodMessage message={linked} channel={channel} />
            : <LinkedMessage message={linked} channel={channel} />);
    }
    return cards.length ? <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{cards}</div> : null;
}

export default definePlugin({
    name: "MessageLinkEmbeds",
    description: "Adds a preview to messages that link another message",
    authors: [Devs.TheSun, Devs.Ven, Devs.RyanCaoDev],
    settings,

    renderMessageAccessory: props => props.isMessageSnapshot ? null : <Accessory message={props.message} />,

    stop() {
        queue.length = 0;
    },
});
