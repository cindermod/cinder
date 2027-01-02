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
// card: where the message is ("Server - its name › #channel" / "Direct Message - @name"), its author, time,
// text (Discord's markdown through Cinder's Parser: blocks drawn, inline styles as words), images and a line per other
// file. Vencord's automod embeds setting picks a smaller card (same rule for "prefer"). Messages not in
// Cinder's store are fetched one at a time (the history around them, as Vencord does) and kept.

import { definePluginSettings } from "@api/Settings";
import { fetchMessage } from "@api/Upload";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Button, ChannelStore, GuildMemberStore, GuildStore, MessageStore, Parser, PermissionsBits, PermissionStore, SelectedChannelStore, Timestamp, UserStore } from "@webpack/common";
import { onAccountsChange } from "cinder/accounts";
import { graphemePrefix } from "cinder/graphemes";
import { hideSpoilers, isSpoilerAttachment, spoilerLinkTest } from "cinder/markdown";
import { accountCertain, currentLogin, onLoginLost } from "cinder/stores";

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
            { label: "Prefer automod embeds when they can show everything", value: "prefer" },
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

// "channelId:messageId" -> the linked message, or null when Discord doesn't give it out (not asked for again
// until the cache is cleared, as in Vencord).
export const messageCache = new Map<string, any>();

// Cinder prepares the previews of 80 messages of the open chat at once, not only of those on screen. So the
// messages are asked for one at a time with a pause in between, those drawn last first, and only
// while a chat with a link to them is open. When Discord says to slow down, or doesn't answer, the pause
// grows. Switching the plugin off and on changes nothing about that: a request that is under way still
// counts, and so does the time Discord asked for.
const PAUSE = 1500, LONGEST = 5 * 60_000;   // ms
interface Wanted { session: object, key: string, channelId: string, messageId: string, sources: Map<string, any>; }   // sources: the messages with the link
let queue: Wanted[] = [];
let asking: Wanted | undefined;             // the request that is under way
let pause = PAUSE, next = 0;                // next: when the next request may go out
let timer: any, running = false;
const deleted = new Set<string>();          // ids of messages deleted lately: the store may have dropped them before
const now = (): number => (globalThis as any).__native.now();   // the clock of Cinder's timers: it never jumps

const redraw = (soon = false) => (globalThis as any).__cinder.uiSchedule?.(soon);

let session = {};
let owner: ReturnType<typeof currentLogin> = null;
let unsubscribe: (() => void) | undefined;

function reset() {
    owner = accountCertain() ? currentLogin() : null;
    session = {};
    shown.clear();
    deleted.clear();
    messageCache.clear();
    queue = [];
    asking?.sources.clear();
    clearTimeout(timer);
    timer = undefined;
    // Keep an outstanding request and its cooldown, even across sign-ins.
}

function active() {
    if (!running) return false;
    if (owner !== (accountCertain() ? currentLogin() : null)) reset();
    return !!owner;
}

function remember(key: string, message: any) {
    messageCache.delete(key);
    messageCache.set(key, message);
    while (messageCache.size > LIMIT) messageCache.delete(messageCache.keys().next().value!);
}

// A message as it is now: the one that was drawn or queued can be older.
const current = (m: any) => MessageStore.getMessage(m.channel_id, m.id) ?? m;

// For a deleted message nothing is asked. The store marks only those it still has (the newest of a chat), so
// they are counted here as well.
function messagesDeleted(ids: string[]) {
    for (const id of ids) {
        deleted.add(id);
        asking?.sources.delete(id);
        for (const w of queue) w.sources.delete(id);
    }
    while (deleted.size > LIMIT) deleted.delete(deleted.keys().next().value!);
}

// Whether one of its messages still wants it: the settings, the permissions or the message may have changed.
const links = (w: Wanted, sources = [...w.sources.values()]) => sources.map(current)
    .some(m => !m.deleted && linksIn(m).some(l => l.channelId === w.channelId && l.messageId === w.messageId));

// What is known without asking: a preview that is there, or the message itself, which Discord sent meanwhile.
function known(key: string, channelId: string, messageId: string) {
    const stored = !messageCache.get(key) && MessageStore.getMessage(channelId, messageId);
    if (stored) remember(key, stored);
    return messageCache.get(key);
}

function schedule() {
    if (asking || timer !== undefined || !queue.length) return;
    timer = setTimeout(() => { timer = undefined; ask(); }, Math.max(0, next - now()));
}

async function ask() {
    if (!active()) return;
    // In a chat that the user has left, its links are wanted again when it is next open.
    const chats = SelectedChannelStore.getShownChannelIds();
    let w: Wanted | undefined;
    while ((w = queue.shift())) {
        if (known(w.key, w.channelId, w.messageId)) { redraw(); continue; }
        if (!messageCache.has(w.key) && links(w, [...w.sources.values()].filter(m => chats.includes(m.channel_id)))) break;
    }
    if (!w) return;
    asking = w;
    let message: any = null, failed: any;
    try { message = await fetchMessage(w.channelId, w.messageId); } catch (e) { failed = e; }
    asking = undefined;
    // A rate limit, an error of Discord's own or no answer at all (0) say nothing about the message.
    // Everything else, like 404, is an answer.
    const again = failed?.status === 0 || failed?.status === 429 || failed?.status >= 500;
    pause = again ? Math.min(pause * 2, LONGEST) : PAUSE;
    next = now() + Math.max(pause, (again && failed.body?.retry_after || 0) * 1000);
    if (!running) return;   // switched off meanwhile
    if (!active() || w.session !== session) return schedule();
    if (again) queue.push(w);
    else if (known(w.key, w.channelId, w.messageId)) redraw();
    else if (links(w)) {
        remember(w.key, message);
        if (message) redraw();
    }
    schedule();
}

function linkedMessage(channelId: string, messageId: string, source: any) {
    const key = `${channelId}:${messageId}`;
    const message = known(key, channelId, messageId);
    if (message || messageCache.has(key)) return message;
    if (deleted.has(source.id) || current(source).deleted) return null;       // (MessageLogger still shows it, with a preview that is there)
    const w = asking?.key === key && asking.session === session ? asking : queue.find(w => w.key === key);
    if (w) w.sources.set(source.id, source);        // also while it is under way: the first one can be deleted meanwhile
    else queue.unshift({ session, key, channelId, messageId, sources: new Map([[source.id, source]]) });
    schedule();
    return null;
}

/** The links in a message to embed: at most 5, each message once, only channels you can see. */
export function linksIn(message: any) {
    const out: { channelId: string, messageId: string, channel: any; }[] = [];
    const seen = new Set<string>();
    const { listMode, idList } = settings.store;
    for (const [, channelId, messageId] of hideSpoilers(String(message?.content ?? ""), " ").matchAll(messageLinkRegex)) {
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
    return [`Server - ${guild?.name ? `${guild.name} › ` : ""}#${channel.name ?? "unknown"}`, guild?.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.png?size=32` : undefined];
}

// The words of a message as one line of text (mentions, emoji, timestamps as Discord shows them).
export const plainText = (content: string, guildId?: string) => Parser.inlineText(content, { guildId });

// Discord covers a picture that is marked as a spoiler (a flag, or its name's start), and one from a link in
// ||hidden text||. So does the preview, until it is clicked. (Hidden text itself is "[spoiler]" already.)
const shown = new Set<string>();            // the covered pictures that were clicked

export function images(message: any) {
    const hidden = spoilerLinkTest(String(message.content ?? ""));
    const out: { url: string, width: number, height: number, spoiler: boolean; }[] = [];
    for (const a of message.attachments ?? [])
        if (a.content_type?.startsWith("image/")) out.push({
            url: a.proxy_url ?? a.url, width: a.width, height: a.height,
            spoiler: isSpoilerAttachment(a),
        });
    for (const e of message.embeds ?? []) {
        if (e.type === "image" && (e.image ?? e.thumbnail)) {
            const i = e.image ?? e.thumbnail;
            out.push({ url: i.proxy_url ?? i.url, width: i.width, height: i.height, spoiler: hidden(e.url) || hidden(i.url) });
        } else if (e.url && e.type === "gifv" && !tenorRegex.test(e.url) && e.thumbnail) {
            out.push({ url: e.thumbnail.proxy_url ?? e.thumbnail.url, width: e.thumbnail.width, height: e.thumbnail.height, spoiler: hidden(e.url) || hidden(e.thumbnail.url) });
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

function Picture({ url, width, height, spoiler, owner }: { owner: string, url: string, width: number, height: number, spoiler: boolean; }) {
    const size = fit(width, height);
    const key = `${owner}:${url}`;
    if (!spoiler || shown.has(key)) return <img src={url} {...size} style={{ borderRadius: 4 }} />;
    const opened = session;
    // The address isn't even loaded before the click.
    return (
        <div
            onClick={() => {
                if (!active() || opened !== session) return;
                if (shown.size > LIMIT) shown.clear();
                shown.add(key);
                redraw();
            }}
            style={{
                ...size, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 4,
                background: "var(--background-modifier-accent)", color: "var(--text-muted)", fontSize: 13, cursor: "pointer",
            }}
        >
            Spoiler, click to show
        </div>
    );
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
        .map((a: any) => `\u{1F4CE} ${isSpoilerAttachment(a) ? "spoiler attachment" : a.filename || String(a.url ?? "").split("?")[0].split("/").pop() || "file"}${a.size >= 0 ? ` (${size(a.size)})` : ""}`);
}

// What else Discord draws in a message: link previews and bots' embeds, a forwarded message, stickers and a poll. Without
// them a message that has nothing else gives an empty card.
const EMBED_TEXT = 500;
export function extras(message: any): { title?: string, text?: string, pics: ReturnType<typeof images>; }[] {
    const out: ReturnType<typeof extras> = [];
    const hidden = spoilerLinkTest(String(message.content ?? ""));
    // A cut inside a spoiler would lose its closing bars. Mask each field first.
    const mask = (text?: string) => hideSpoilers(text ?? "", "[spoiler]");
    for (const { message: m } of message.message_snapshots ?? []) {
        if (!m) continue;
        out.push({ title: "Forwarded", text: [m.content, ...fileLines(m)].filter(Boolean).join("\n"), pics: images(m) }, ...extras(m));
    }
    for (const e of message.embeds ?? []) {
        if (e.type === "image" || (e.type === "gifv" && !tenorRegex.test(e.url ?? ""))) continue;   // (images() has it)
        // Discord covers the preview of a link in ||hidden text||, words and all.
        if (hidden(e.url)) { out.push({ text: "[spoiler]", pics: [] }); continue; }
        const pic = e.image ?? e.thumbnail, about = mask(e.description);
        const fields = (e.fields ?? []).map((f: any) => `${mask(f.name)}: ${mask(f.value)}`).join("\n");
        const text = [e.type === "gifv" ? "" : about, fields].filter(Boolean).join("\n");
        out.push({
            title: e.type === "gifv" ? undefined : mask(e.title || e.author?.name || e.provider?.name) || undefined,
            text: text.length > EMBED_TEXT ? `${graphemePrefix(text, EMBED_TEXT)}\u2026` : text,
            pics: pic?.url ? [{ url: pic.proxy_url ?? pic.url, width: pic.width, height: pic.height, spoiler: hidden(pic.url) }] : [],
        });
    }
    for (const s of message.sticker_items ?? []) out.push({ text: `Sticker: ${s.name}`, pics: [] });
    if (message.poll) out.push({ title: "Poll", text: message.poll.question?.text, pics: [] });
    return out.filter(x => x.title || x.text || x.pics.length);
}

// As in a message's header: the nickname in the role's colour, and the time as Discord writes it.
function NameAndTime({ author, message, guildId, size }: { author: any; message: any; guildId?: string | null; size: number; }) {
    const member = guildId && author?.id ? GuildMemberStore.getMember(guildId, author.id) : null;
    return (
        <>
            <span style={{ fontWeight: 600, color: member?.colorString ?? undefined }}>{member?.nick ?? author?.globalName ?? author?.username ?? "Unknown"}</span>
            {message.timestamp && <Timestamp timestamp={new Date(message.timestamp)} style={{ fontSize: size, color: "var(--text-muted)" }} />}
        </>
    );
}

// The automod embed's look: smaller, the place and author on one line each, a bar on the left.
function AutomodMessage({ message, channel }: { message: any, channel: any; }) {
    const [label, icon] = where(channel);
    const author = UserStore.getUser(message.author?.id) ?? message.author;
    const pics = images(message);
    const text = message.content
        ? Parser.parse(message.content, false, { guildId: channel.guild_id })
        : (message.attachments?.length ?? 0) <= pics.length ? "" : noContent(message.attachments?.length ?? 0, message.embeds?.length ?? 0);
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
                <NameAndTime author={author} message={message} guildId={channel.guild_id} size={11} />
            </div>
            {text && <div style={{ fontSize: 13 }}>{text}</div>}
            {pics.map(p => <Picture {...p} owner={message.id} />)}
            </div>
        </div>
    );
}

// Cinder's rows don't wrap: as many reactions in each as fit into the card's 412 px, at 9 px a digit and 38 px for the rest.
export function reactionRows(message: any): any[][] {
    const rows: any[][] = [];
    let left = 0;
    for (const r of message.reactions ?? []) {
        if (!r?.emoji || !(r.count > 0)) continue;
        const width = 38 + 9 * String(r.count).length;
        if (width > left) { rows.push([]); left = 412; }
        rows.at(-1)!.push(r);
        left -= width;
    }
    return rows;
}

// The reactions as they are, without clicks (Vencord's card shows Discord's own, which can be clicked).
function Reactions({ message }: { message: any; }) {
    const rows = reactionRows(message);
    if (!rows.length) return null;
    return <>{rows.map(row => (
        <div style={{ display: "flex", gap: 4 }}>
            {row.map(({ emoji, count, me }: any) => (
                <div style={{
                    display: "flex", alignItems: "center", gap: 6, padding: 4, borderRadius: 8, fontSize: 14,
                    background: me ? "var(--background-modifier-selected)" : "var(--background-modifier-accent)",
                }}>
                    {emoji.id
                        ? <img src={`${CDN}/emojis/${emoji.id}.webp?size=32`} alt={`:${emoji.name ?? "emoji"}:`} width={16} height={16} />
                        : <span>{emoji.name ?? "?"}</span>}
                    <span>{String(count)}</span>
                </div>
            ))}
        </div>
    ))}</>;
}

function LinkedMessage({ message, channel }: { message: any, channel: any; }) {
    const [label, icon] = where(channel);
    const author = UserStore.getUser(message.author?.id) ?? message.author;
    const pics = images(message);
    const files = fileLines(message);
    const more = extras(message);
    // No text: the placeholder only when nothing below shows what the message has (the files are listed).
    const text = message.content
        ? Parser.parse(message.content, false, { guildId: channel.guild_id })
        : (message.attachments?.length ?? 0) <= pics.length || files.length ? "" : noContent(message.attachments?.length ?? 0, message.embeds?.length ?? 0);
    const linked = (
        <>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <img src={avatarOf(author)} width={20} height={20} style={{ borderRadius: "50%" }} />
                <NameAndTime author={author} message={message} guildId={channel.guild_id} size={12} />
            </div>
            {text && <div>{text}</div>}
            {pics.map(p => <Picture {...p} owner={message.id} />)}
            {files.map(f => <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{f}</span>)}
            {more.map(x => (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                    {x.title && <span style={{ fontWeight: 600 }}>{x.title}</span>}
                    {x.text && <div>{Parser.parse(x.text, false, { guildId: channel.guild_id })}</div>}
                    {x.pics.map(p => <Picture {...p} owner={message.id} />)}
                </div>
            ))}
            {!text && !pics.length && !files.length && !more.length && <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Open the message to see what it has.</span>}
            <Reactions message={message} />
        </>
    );
    // The card has the colour of Discord's embeds. With the setting the message has a darker box of its own in it, and the
    // card is wider by that box's padding, so the message keeps its 412 px.
    const boxed = settings.store.messageBackgroundColor;
    return (
        <div style={{
            display: "flex", flexDirection: "column", gap: 6, padding: 10, marginTop: 4, borderRadius: 4, width: boxed ? 448 : 432,
            background: "var(--background-surface-high, #2b2d31)",
        }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
                {icon && <img src={icon} width={16} height={16} style={{ borderRadius: "50%" }} />}
                <span>{label}</span>
            </div>
            {boxed
                ? <div className="vc-mle-message" style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 8, background: "var(--background-base-lower, #1e1f22)" }}>{linked}</div>
                : linked}
        </div>
    );
}

function Accessory({ message }: { message: any; }) {
    const cards = [] as any[];
    for (const { channelId, messageId, channel } of linksIn(current(message))) {
        const linked = linkedMessage(channelId, messageId, message);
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
    uses: ["image.paint"],
    privacy: [],
    security: [],
    settings,

    flux: {
        READY() { active(); },
        RESUMED() { active(); },
        MESSAGE_DELETE({ id }: any) { messagesDeleted([id]); },
        MESSAGE_DELETE_BULK({ ids }: any) { if (Array.isArray(ids)) messagesDeleted(ids); },
    },

    renderMessageAccessory: props => props.isMessageSnapshot || !active() ? null : <Accessory message={props.message} />,

    start() {
        if (running) return;
        running = true;
        active();
        const lost = onLoginLost(() => { reset(); redraw(true); });
        const accounts = onAccountsChange(() => { active(); redraw(true); });
        unsubscribe = () => { lost(); accounts(); };
    },

    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        shown.clear();
        running = false;
        queue = [];
        asking?.sources.clear();   // the same login can reattach sources when switched back on
        clearTimeout(timer);
        timer = undefined;
    },
});
