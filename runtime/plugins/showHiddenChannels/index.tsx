/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShowHiddenChannels (Devs.BigDuck, Devs.AverageReactEnjoyer,
 * Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini).
 *
 * Discord sends every channel of a guild, including the ones you cannot see. Vencord patches the
 * client's permission checks; here each hidden channel gets a local overwrite letting you view it
 * (Phoenix only, nothing is sent to Discord), so it shows in the channel list. Opening one shows
 * no messages: Discord still refuses to send them. Phoenix would act on the overwrite (join the
 * voice channel on a click, send typing, messages and acks, fetch messages); those requests are
 * changed or blocked here, so nothing goes to Discord for a hidden channel (gatewaySend, httpBlock).
 *
 * Turning the plugin (or a setting) on or off needs no restart: the hidden channels are handed to
 * Phoenix again as CHANNEL_UPDATEs with the overwrite added or taken away, in batches, the open
 * server's first. A batch holds channel ids; each update is made when its batch goes, and a newer
 * Discord event drops it.
 *
 * Where Cinder can change the channel list's names (Windows), hidden channels get Phoenix's lock
 * icon before the name (or an eye-slash after it); elsewhere, and for categories, a "🔒 " prefix.
 * Vencord's lock screen is a modal here: it opens when you open a hidden channel, and from the
 * channel's context menu ("Hidden Channel Info", the only way for voice channels).
 */

import { sendBotMessage } from "@api/Commands";
import { onlyChanged } from "@api/Gateway";
import { definePluginSettings, savedValue } from "@api/Settings";
import { PhoenixIcon } from "@components/PhoenixIcon";
import { Devs } from "@utils/constants";
import { redrawChannelNames } from "@utils/misc";
import { closeModal, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, FluxDispatcher, GuildMemberStore, GuildStore, Menu, Modal, SelectedChannelStore, SelectedGuildStore, SnowflakeUtils, UserStore, VoiceStateStore } from "@webpack/common";

// Vencord's values, so a Vencord settings import carries the choice over.
const enum ChannelFilter { All, VoiceChannels, VoiceChannelsWithUsers }
const enum ShowMode { LockIcon, HiddenIconWithMutedStyle }

// Changing a setting hands the hidden channels to Phoenix again with it applied, once the changes
// stop for SETTLE_MS (the native settings page saves the prefix on every key).
const SETTLE_MS = 600;
let reapplyTimer: any;
const reapplyOnChange = () => {
    if (!running) return;
    if (reapplyTimer) clearTimeout(reapplyTimer);
    reapplyTimer = setTimeout(() => { reapplyTimer = undefined; if (running) reapply(); }, SETTLE_MS);
};

export const settings = definePluginSettings({
    channelFilter: {
        description: "Which hidden channels to show. Other hidden channels only show their name and topic if Discord didn't hide them, but in voice channels you can still see who's connected.",
        type: OptionType.SELECT,
        options: [
            { label: "All hidden channels", value: ChannelFilter.All, default: true },
            { label: "Only voice and stage channels", value: ChannelFilter.VoiceChannels },
            { label: "Only voice and stage channels with users connected", value: ChannelFilter.VoiceChannelsWithUsers },
        ],
        onChange: reapplyOnChange,
    },
    showMode: {
        description: "The mode used to display hidden channels (Cinder: a lock icon before the name, or an eye-slash icon after it; no muted colour).",
        type: OptionType.SELECT,
        options: [
            { label: "Plain style with Lock Icon instead", value: ShowMode.LockIcon, default: true },
            { label: "Muted style with hidden eye icon on the right", value: ShowMode.HiddenIconWithMutedStyle },
        ],
        // Phoenix keeps text rows until a channel changes: handed over again, they are drawn anew.
        onChange: reapplyOnChange,
    },
    namePrefix: {
        description: "Put in front of hidden channels' names. Empty: \"🔒 \" only where Cinder can't draw the icon (Linux, macOS, categories).",
        type: OptionType.STRING,
        default: "",
        onChange: reapplyOnChange,
    },
    // Cinder: who you were last session, for the guild that comes before READY (see onGuild).
    lastUser: {
        description: "The account seen at the last login",
        type: OptionType.STRING,
        default: "",
        hidden: true,
    },
});

const VIEW_CHANNEL = 1n << 10n;
const ADMINISTRATOR = 1n << 3n;
const VOICE_TYPES = new Set([2, 13]);
const THREAD_TYPES = new Set([10, 11, 12]);
const CATEGORY = 4;
const OBFUSCATED = 1 << 17, REQUIRE_TAG = 1 << 4, IS_SPOILER_CHANNEL = 1 << 21;
const FALLBACK_PREFIX = "🔒 ";
const BATCH = 50, BATCH_MS = 50;        // CHANNEL_UPDATEs handed to Phoenix per tick
const SELECT_WINDOW_MS = 2000;          // a refused message fetch opens the lock screen this soon after a select

const big = (v: any) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
// Of a permission number, only the two bits that decide here. Discord writes them as text, and in the READY of a big account
// are 100,000 and more, but few different ones: BigInt is asked once for each.
const VIEW = Number(VIEW_CHANNEL), ADMIN = Number(ADMINISTRATOR);
const known = new Map<string, number>();
function bits(v: any) {
    let b = known.get(v);
    if (b === undefined) {
        b = Number(big(v) & (VIEW_CHANNEL | ADMINISTRATOR));
        if (known.size >= 5000) known.clear();
        if (typeof v === "string") known.set(v, b);
    }
    return b;
}
const now = () => globalThis.__native?.now?.() ?? Date.now();
const clone = (o: any) => JSON.parse(JSON.stringify(o));
// The same of a channel, without the way over text for most of it (READY can have thousands).
function copyChannel(c: any) {
    const out = { ...c };
    for (const k in out) {
        const v = out[k];
        if (!v || typeof v !== "object") continue;
        out[k] = k === "permission_overwrites" && Array.isArray(v) ? v.map(o => ({ ...o })) : clone(v);
    }
    return out;
}

// serverPerms: your permissions in the server before a channel's overwrites, and yours: your roles, worked out for
// its first channel and kept for the others (each pass makes its own guild object, for one user's roles).
type Info = { id: string; ownerId?: string; roles: Record<string, any>; serverPerms?: number; yours?: Set<string>; };
function serverPerms(guild: Info, myRoles: string[]) {
    let perms = bits(guild.roles[guild.id]?.permissions);
    for (const r of myRoles) perms |= bits(guild.roles[r]?.permissions);
    return perms;
}

function canView(channel: any, guild: Info, me: string, myRoles: string[]) {
    if (guild.ownerId === me) return true;
    const perms = guild.serverPerms ??= serverPerms(guild, myRoles);
    if (perms & ADMIN) return true;
    // Yours goes before your roles', those before everyone's (each time the first one for that id), and allowed before denied.
    const ows: any[] = channel.permission_overwrites ?? [], yours = guild.yours ??= new Set(myRoles);
    let everyone: any, mine: any, roles = 0, denied = 0;
    for (let i = 0; i < ows.length; i++) {
        const o = ows[i], id = o.id;
        if (id === guild.id) everyone ??= o;
        else if (o.type === 1) { if (id === me) mine ??= o; }
        else if (o.type === 0 && yours.has(id)) { roles |= bits(o.allow); denied |= bits(o.deny); }
    }
    if (mine) { if (bits(mine.allow) & VIEW) return true; if (bits(mine.deny) & VIEW) return false; }
    if (roles & VIEW) return true;
    if (denied & VIEW) return false;
    if (everyone) { if (bits(everyone.allow) & VIEW) return true; if (bits(everyone.deny) & VIEW) return false; }
    return (perms & VIEW) !== 0;
}

function wanted(channel: any, hasUsers: (channelId: string) => boolean) {
    switch (settings.store.channelFilter) {
        case ChannelFilter.VoiceChannels: return VOICE_TYPES.has(channel.type);
        case ChannelFilter.VoiceChannelsWithUsers: return VOICE_TYPES.has(channel.type) && hasUsers(channel.id);
        default: return true;
    }
}

// Whether the channel list draws plugin names (the lock icon) on this channel's row:
// __native.channelListRows() bit 1 voice rows, bit 2 text rows; categories never.
function iconRow(channel: any) {
    const rows = globalThis.__native?.channelListRows?.() ?? 0;
    if (channel.type === CATEGORY) return false;
    return !!(rows & (VOICE_TYPES.has(channel.type) ? 1 : 2));
}

function prefixFor(channel: any) {
    return settings.store.namePrefix || (iconRow(channel) ? "" : FALLBACK_PREFIX);
}

// Hidden channels Phoenix has been given with the overwrite (id -> the channel as Discord sent it).
export const hidden = new Map<string, any>();
let running = false;
let idleAt = 0;   // when the CHANNEL_UPDATEs handed out last have all gone

// Whether `channel` is one to reveal: hidden from you and wanted by the filter.
function isHiddenFor(channel: any, guild: any, me: string, myRoles: string[], hasUsers: (id: string) => boolean) {
    if (!channel?.id || THREAD_TYPES.has(channel.type)) return false;
    if (channel.type === CATEGORY && settings.store.channelFilter !== ChannelFilter.All) return false;
    return !canView(channel, guild, me, myRoles) && wanted(channel, hasUsers);
}

// Gives `channel` (Discord's data, changed in place) the overwrite and the prefix; keeps the original.
function addOverwrite(channel: any, guildId: string, me: string) {
    const original = copyChannel(channel);
    original.guild_id ??= guildId;   // a GUILD_CREATE's channels carry none; a CHANNEL_UPDATE needs it
    original.permission_overwrites ??= [];   // handed back, it must replace the overwrite in Cinder's stores too
    const ows = channel.permission_overwrites ??= [];
    const mine = ows.find((o: any) => o.type === 1 && o.id === me);
    if (mine) {
        mine.deny = String(big(mine.deny) & ~VIEW_CHANNEL);
        mine.allow = String(big(mine.allow) | VIEW_CHANNEL);
    } else {
        ows.push({ id: me, type: 1, allow: String(VIEW_CHANNEL), deny: "0" });
    }
    // Discord sends a hidden channel obfuscated (flag 1 << 17). With the overwrite alone such a
    // channel stayed out of Phoenix's list (2.0.101989, live), so it goes on without the flag. Its
    // name may be left out too (only id, type, position and parent are guaranteed).
    if (typeof channel.flags === "number" && channel.flags & OBFUSCATED) channel.flags &= ~OBFUSCATED;
    if (typeof channel.name !== "string" || !channel.name) channel.name = "hidden";
    const prefix = prefixFor(channel);
    if (prefix && typeof channel.name === "string" && !channel.name.startsWith(prefix)) channel.name = prefix + channel.name;
    hidden.set(channel.id, original);
}

// Gives `channel` the overwrite (in place); true if it was hidden and wanted. Keeps the original.
function reveal(channel: any, guild: any, me: string, myRoles: string[], hasUsers: (id: string) => boolean) {
    if (!channel?.id || THREAD_TYPES.has(channel.type)) return false;
    if (channel.type === CATEGORY && settings.store.channelFilter !== ChannelFilter.All) return false;
    if (!isHiddenFor(channel, guild, me, myRoles, hasUsers)) {
        hidden.delete(channel.id);   // visible now (or no longer wanted): Discord's own data stands
        return false;
    }
    addOverwrite(channel, guild.id, me);
    return true;
}

function guildInfo(g: any) {
    const list = g.roles ?? g.properties?.roles ?? [];
    let roles = list;
    if (Array.isArray(list)) { roles = {}; for (const r of list) roles[r.id] = r; }
    return { id: g.id, ownerId: g.owner_id ?? g.properties?.owner_id, roles };
}

function revealGuild(g: any, me: string, myRoles: string[]) {
    const at: number[] = [];   // the places in g.channels of those it changed
    if (!g?.channels) return at;
    const info = guildInfo(g);
    const hasUsers = occupied(() => (g.voice_states ?? []).map((v: any) => v?.channel_id));
    for (let i = 0; i < g.channels.length; i++) if (reveal(g.channels[i], info, me, myRoles, hasUsers)) at.push(i);
    return at;
}

const rolesFromStore = (guildId: string, me: string) => GuildMemberStore.getMember(guildId, me)?.roles ?? [];

// Whether someone is connected to a channel. The channels of everyone in voice are only listed when
// the filter asks, and once.
function occupied(list: () => string[]) {
    let ids: Set<string> | undefined;
    return (id: string) => (ids ??= new Set(list())).has(id);
}
const storeHasUsers = (guildId: string) => occupied(() => Object.values(VoiceStateStore.getVoiceStates(guildId)).map((v: any) => v?.channelId));

// A channel record from Cinder's ChannelStore as Discord sends it (no helpers, no Cinder fields).
function rawChannel(ch: any) {
    const out: any = {};
    for (const [k, v] of Object.entries(ch)) if (typeof v !== "function" && k !== "guildId") out[k] = v;
    return clone(out);
}

// CHANNEL_UPDATEs not handed to Phoenix yet, by channel id. A batch holds ids only: each frame is
// looked up when its batch goes. A newer event for the channel (the gateway handlers below) drops
// it, and so does any change to the channel's overwrites in Cinder's stores since it was queued
// (Discord's own update while the plugin is off, which no handler sees) or the channel's deletion.
// Every batch's timer is set when the batch is made: after stop() only timers stop() itself sets
// still run, and they can set no further ones.
type Pending = { frame: any; restore: boolean; guild: string; expect: string; };
const pending = new Map<string, Pending>();
type Batch = { ids: string[]; sent: boolean; };
let batches: Batch[] = [];
const owsKey = (c: any) => JSON.stringify(c?.permission_overwrites ?? []);

function go(b: Batch) {
    if (b.sent) return;
    b.sent = true;
    batches = batches.filter(x => x !== b);
    for (const id of b.ids) {
        const p = pending.get(id);
        if (!p) continue;
        pending.delete(id);
        const cur = ChannelStore.getChannel(id);
        if (!cur || owsKey(cur) !== p.expect) {   // deleted, or changed since it was queued
            if (!p.restore) hidden.delete(id);
            continue;
        }
        FluxDispatcher.dispatch({ type: "CHANNEL_UPDATE", d: p.frame });
    }
    // The last one: rows Phoenix built while JS was busy (they got no name from the plugin) are
    // asked again.
    if (!batches.length) redrawChannelNames();
}

// Hands the queued ids to Phoenix BATCH per tick, after what is already waiting; right away if
// nothing is.
function schedule(ids: string[]) {
    if (!ids.length) return;
    const t = now();
    const start = idleAt > t ? idleAt - t + BATCH_MS : 0;
    const made: Batch[] = [];
    for (let i = 0; i < ids.length; i += BATCH) made.push({ ids: ids.slice(i, i + BATCH), sent: false });
    batches.push(...made);   // all of them first: go() redraws when none is left
    made.forEach((b, n) => {
        const at = start + n * BATCH_MS;
        if (at === 0) go(b);
        else setTimeout(() => go(b), at);
    });
    idleAt = t + start + Math.floor((ids.length - 1) / BATCH) * BATCH_MS;
}

function queue(frames: any[], restore: boolean) {
    for (const d of frames) pending.set(d.id, { frame: d, restore, guild: d.guild_id, expect: owsKey(ChannelStore.getChannel(d.id)) });
    schedule(frames.map(d => d.id));
}

// Drops what is queued for these channels (a newer event for them came).
function unqueue(match: (id: string, p: Pending) => boolean) {
    for (const [id, p] of [...pending]) if (match(id, p)) pending.delete(id);
}

// The open server's channels before all others: with many servers the updates take some seconds, and
// that list is the one being looked at.
function openServerFirst(channels: any[]) {
    const open = SelectedGuildStore.getGuildId();
    if (!open) return channels;
    const first: any[] = [], rest: any[] = [];
    for (const c of channels) (c?.guild_id === open ? first : rest).push(c);
    return first.concat(rest);
}

// Whether a channel of Cinder's stores has the overwrite: they get what Phoenix gets.
const revealed = (c: any, me: string) => !!c?.permission_overwrites?.some((o: any) => o.type === 1 && o.id === me && bits(o.allow) & VIEW);

// Every hidden channel Cinder's stores know, revealed (the plugin turned on after login). One pass
// over the stores' channels, a slice per tick (SCAN_MS or SCAN_MAX channels); a channel is copied
// only once it is known to be hidden.
const SCAN_MS = 8, SCAN_MAX = 1500;
let scan = 0;   // the current pass; a newer one, a reapply or a stop ends the one before
// again: after a READY. What is known as hidden may have reached Phoenix without the overwrite: that goes once more, as the
// stores have it now. only: the servers to look at (such a pass doesn't end the one over all of them, and ends with it).
function revealAll(again = false, only?: string[]) {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || !running) return;
    const pass = only ? scan : ++scan;
    const list = openServerFirst(only ? only.flatMap(id => Object.values(ChannelStore.getMutableGuildChannelsForGuild(id))) : Object.values(ChannelStore.getMutableGuildChannels()));
    let i = 0, count = 0;
    const step = () => {
        if (pass !== scan || !running) return;
        const t = now(), frames: any[] = [];
        const guilds = new Map<string, any>();   // per slice: roles can change between two
        for (let n = 0; i < list.length && n < SCAN_MAX && now() - t < SCAN_MS; n++) {
            const ch = list[i++];
            const gid = ch?.guild_id;
            const waits = gid && pending.get(ch.id);
            if (!gid || waits && (waits.restore || !again) || hidden.has(ch.id) && (!again || revealed(ch, me))) continue;
            let g = guilds.get(gid);
            if (g === undefined) {
                const rec = GuildStore.getGuild(gid);
                g = rec ? { info: guildInfo(rec), roles: rolesFromStore(gid, me), hasUsers: storeHasUsers(gid) } : null;
                guilds.set(gid, g);
            }
            if (!g) continue;
            if (!isHiddenFor(ch, g.info, me, g.roles, g.hasUsers)) { hidden.delete(ch.id); pending.delete(ch.id); continue; }
            const d = rawChannel(ch);
            d.guild_id ??= gid;
            addOverwrite(d, gid, me);
            frames.push(d);
        }
        count += frames.length;
        queue(frames, false);
        if (i < list.length) setTimeout(step, 0);
        else if (count) console.info(`ShowHiddenChannels: showing ${count} hidden channel(s)`);
    };
    step();
}

// Every revealed channel handed back as Discord sent it; reveals still waiting are dropped (Phoenix
// still has Discord's data for those). On stop() also the hand-backs still waiting (their timers go
// with the stop): scheduled again from here.
function restoreAll(stopping = false) {
    scan++;
    const dropped = new Set<string>();
    for (const [id, p] of [...pending]) if (!p.restore) { pending.delete(id); dropped.add(id); }
    const frames = openServerFirst([...hidden.values()].filter(c => !dropped.has(c.id)));
    hidden.clear();
    for (const d of frames) pending.set(d.id, { frame: d, restore: true, guild: d.guild_id, expect: owsKey(ChannelStore.getChannel(d.id)) });
    let ids = frames.map(d => d.id);
    if (stopping) {
        const waiting = [...pending.keys()].filter(id => !ids.includes(id));
        ids = [...waiting, ...ids];
        for (const b of batches) b.sent = true;
        batches = [];
        idleAt = 0;
    }
    if (ids.length) console.info(`ShowHiddenChannels: hiding ${ids.length} hidden channel(s)`);
    schedule(ids);
}

// Settings changed: back to Discord's data, then revealed again once those updates have gone.
let revealTimer: any;
function reapply() {
    restoreAll();
    if (revealTimer) clearTimeout(revealTimer);
    revealTimer = undefined;
    const wait = Math.max(0, idleAt - now());
    if (wait) revealTimer = setTimeout(() => { revealTimer = undefined; revealAll(); }, wait + BATCH_MS);
    else revealAll();
}

// ---- the lock screen ------------------------------------------------------------------------------

const TYPE_NAMES: Record<number, string> = { 0: "Text", 5: "Announcement", 15: "Forum", 16: "Media", 2: "Voice", 13: "Stage", 4: "Category" };
const FORUM_LAYOUTS: Record<number, string> = { 0: "Not set", 1: "List", 2: "Gallery" };
const SORT_ORDERS: Record<number, string> = { 0: "Latest activity", 1: "Creation date" };
const VIDEO_QUALITY: Record<number, string> = { 1: "Auto", 2: "720p" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const isForumLike = (c: any) => c.type === 15 || c.type === 16;
const isVocal = (c: any) => VOICE_TYPES.has(c.type);
const hasFlag = (c: any, f: number) => ((c.flags ?? 0) & f) !== 0;
// The channel as Discord sent it: without the overwrite and the name prefix.
const original = (c: any) => hidden.get(c.id) ?? c;

export function formatDuration(amount: number, unit: "seconds" | "minutes") {
    let s = Math.round(unit === "minutes" ? amount * 60 : amount);
    const parts: string[] = [];
    for (const [name, size] of [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const) {
        const n = Math.floor(s / size);
        s -= n * size;
        if (n) parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
    }
    return parts.join(", ") || "0 seconds";
}
const slowmode = (seconds: number | undefined) => seconds ? formatDuration(seconds, "seconds") : "Off";

function categoryName(c: any) {
    if (c.parent_id == null) return "None";
    const parent = ChannelStore.getChannel(c.parent_id);
    if (!parent || hasFlag(original(parent), OBFUSCATED)) return "Hidden Category Name";
    return original(parent).name ?? "Hidden Category Name";
}

function createdOn(id: string) {
    const d = new Date(SnowflakeUtils.extractTimestamp(id));
    return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function channelDetails(c: any): [string, string][] {
    const out: [string, string][] = [["Category", categoryName(c)], ["Created", createdOn(c.id)]];
    // Discord only guarantees the id, type, position and parent of obfuscated channels.
    if (hasFlag(c, OBFUSCATED)) return out;
    if (c.type !== 5) out.push([isForumLike(c) ? "Post slowmode" : "Slowmode", slowmode(c.rate_limit_per_user)]);
    if (isForumLike(c)) out.push(["Slowmode in posts", slowmode(c.default_thread_rate_limit_per_user)]);
    if (c.type === 0 || c.type === 5 || isForumLike(c)) {
        // Discord falls back to 3 days when the channel doesn't set it
        out.push([`Hides inactive ${isForumLike(c) ? "post" : "thread"}s after`, formatDuration(c.default_auto_archive_duration ?? 4320, "minutes")]);
    }
    if (c.type === 15) out.push(["Default layout", FORUM_LAYOUTS[c.default_forum_layout ?? 0] ?? "Not set"]);
    if (isForumLike(c)) out.push(["Default sort order", SORT_ORDERS[c.default_sort_order ?? 0] ?? "Latest activity"]);
    if (isVocal(c)) {
        // Stage channels are capped at 64 kbps regardless of the stored bitrate
        const bitrate = c.type === 13 ? Math.min(c.bitrate ?? 0, 64000) : c.bitrate ?? 0;
        out.push(["Bitrate", `${Math.round(bitrate / 1000)} kbps`]);
        out.push(["User limit", c.user_limit > 0 ? `${c.user_limit} users` : "Unlimited"]);
        out.push(["Video quality", VIDEO_QUALITY[c.video_quality_mode ?? 1] ?? "Auto"]);
        // Stage channels don't have a region setting, and null means automatic
        if (c.type === 2 && c.rtc_region !== undefined) out.push(["Region", c.rtc_region ?? "Automatic"]);
    }
    return out;
}

function channelTags(c: any) {
    const tags: string[] = [];
    if (c.nsfw) tags.push("Age-restricted");
    if (hasFlag(c, IS_SPOILER_CHANNEL)) tags.push("Spoiler");
    if (hasFlag(c, REQUIRE_TAG)) tags.push("Posts require a tag");
    return tags;
}

const sectionTitle = (text: string) => <div style={{ fontSize: 16, fontWeight: 600, color: "var(--header-primary)" }}>{text}</div>;

function Header({ c }: { c: any; }) {
    const typeName = (TYPE_NAMES[c.type] ?? "Unknown").toLowerCase();
    const obfuscated = hasFlag(c, OBFUSCATED);
    const tags = obfuscated ? [] : channelTags(c);
    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "8px 0" }}>
            <PhoenixIcon name="Lock" size={48} color="var(--interactive-normal, #b5bac1)" />
            <div style={{ fontSize: 22, fontWeight: 700, color: "var(--header-primary)", textAlign: "center" }}>
                {obfuscated ? `Hidden ${typeName} channel` : c.name}
            </div>
            {!obfuscated && c.topic && <div style={{ color: "var(--text-normal)", textAlign: "center" }}>{c.topic}</div>}
            <div style={{ color: "var(--text-muted)", textAlign: "center" }}>
                {obfuscated ? "You don't have access, so Discord hides its name and contents." : `You don't have access to this ${typeName} channel.`}
            </div>
            {tags.length > 0 && (
                <div style={{ display: "flex", flexDirection: "row", gap: 6 }}>
                    {tags.map(t => <div style={{ fontSize: 12, fontWeight: 600, padding: "2px 8px", borderRadius: 4, background: "#4e5058", color: "#ffffff" }}>{t}</div>)}
                </div>
            )}
        </div>
    );
}

function ConnectedUsers({ c }: { c: any; }) {
    const ids = Object.keys(VoiceStateStore.getVoiceStatesForChannel(c.id) ?? {});
    const guildId = c.guild_id;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {sectionTitle(ids.length ? `Connected - ${ids.length}` : "Connected")}
            {ids.length === 0
                ? <div style={{ color: "var(--text-muted)" }}>Nobody is connected right now.</div>
                : ids.map(id => {
                    const user = UserStore.getUser(id);
                    const name = GuildMemberStore.getNick(guildId, id) ?? user?.global_name ?? user?.globalName ?? user?.username ?? "Unknown user";
                    return (
                        <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8 }}>
                            {user?.getAvatarURL && <img src={user.getAvatarURL(guildId, 40)} style={{ width: 24, height: 24, borderRadius: "50%" }} />}
                            <div style={{ fontWeight: 500, color: "var(--text-normal)" }}>{name}</div>
                        </div>
                    );
                })}
        </div>
    );
}

function Details({ c }: { c: any; }) {
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {sectionTitle("Details")}
            {channelDetails(c).map(([label, value]) => (
                <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
                    <div style={{ width: 200, fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>{label}</div>
                    <div style={{ fontWeight: 500, color: "var(--text-normal)" }}>{value}</div>
                </div>
            ))}
        </div>
    );
}

let lockKey: string | undefined;

export function openLockScreen(channelId: string) {
    const key = `shc-lock-${channelId}`;
    if (lockKey === key) return;   // already showing it
    if (lockKey) closeModal(lockKey);
    lockKey = openModal(props => {
        // Drawn from the stores each time: who is connected stays current.
        const c = original(ChannelStore.getChannel(channelId) ?? { id: channelId });
        return (
            <Modal {...props} title="Hidden Channel" size="medium">
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                    <Header c={c} />
                    {isVocal(c) && <ConnectedUsers c={c} />}
                    <Details c={c} />
                </div>
            </Modal>
        );
    }, { modalKey: key, onCloseCallback: () => { if (lockKey === key) lockKey = undefined; } });
}

const channelOf = (path: string) => /\/channels\/(\d+)/.exec(path ?? "")?.[1];
const inHidden = (path: string) => { const id = channelOf(path); return !!id && hidden.has(id); };

// The newest READY changed below. shown: a channel revealed in it, "" when it has none, undefined when the work on it was cut
// off. ahead: the servers whose channels it leaves out (2.0.101989: the open one, they came before it as INITIAL_GUILD).
// stored: Cinder's stores have had it.
let ready: { session?: string; shown?: string; ahead: string[]; stored?: boolean; } = { ahead: [], stored: true };

// The lock screen opens once per selection of a hidden channel. Coming back to a server, Discord
// selects its last channel again: a lock screen already seen there doesn't open once more. Any other
// channel opened in that server ends that.
let selected = { id: null as string | null, guild: undefined as string | undefined, at: 0, opened: false };
const seenIn = new Map<string, string>();   // server id -> its open channel, whose lock screen was shown

function showLockOnce(id: string) {
    selected.opened = true;
    if (selected.guild) seenIn.set(selected.guild, id);
    openLockScreen(id);
}

export default definePlugin({
    name: "ShowHiddenChannels",
    description: "Shows hidden channels. Discord heavily limited this functionality.",
    authors: [Devs.BigDuck, Devs.AverageReactEnjoyer, Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini],
    privacy: [],
    security: [],
    tags: ["Servers", "Utility"],
    uses: ["image.paint"],   // the avatars on the page of a voice channel
    settings,

    start() {
        // Cinder stored this choice as "all" / "voice" / "voiceWithUsers" before it used Vencord's values.
        const old = { all: ChannelFilter.All, voice: ChannelFilter.VoiceChannels, voiceWithUsers: ChannelFilter.VoiceChannelsWithUsers }[savedValue("ShowHiddenChannels", "channelFilter") as string];
        if (old !== undefined) settings.store.channelFilter = old;
        running = true;
        selected = { id: null, guild: undefined, at: 0, opened: false };
        seenIn.clear();
        ready = { ahead: [], stored: true };
        reapplyTimer = revealTimer = undefined;   // their timers went with the last stop
        // Turned on after login: Phoenix already has Discord's data. Hiding them again (a stop just
        // before) must finish first.
        const wait = Math.max(0, idleAt - now());
        if (wait) revealTimer = setTimeout(() => { revealTimer = undefined; revealAll(); }, wait + BATCH_MS);
        else revealAll();
    },

    stop() {
        running = false;
        if (lockKey) closeModal(lockKey);
        restoreAll(true);
    },

    gateway: {
        READY(d: any) {
            const ahead = new Set<string>((d?.guilds ?? []).filter((g: any) => g?.id && !g.unavailable && !g.channels?.length).map((g: any) => g.id));
            ready = { session: d?.session_id, ahead: [...ahead] };
            const me = d?.user?.id;
            if (!me) return;
            if (settings.store.lastUser !== me) settings.store.lastUser = me;
            // A new session: Phoenix gets all channels afresh, but for the server that came before READY. What was revealed
            // there stays, and flux below looks whether Phoenix has it. (Cinder can ask twice for one READY.)
            for (const [id, c] of [...hidden]) if (!ahead.has(c?.guild_id)) hidden.delete(id);
            pending.clear();
            scan++;
            const places: (string | number)[][] = [];
            let one = "";
            const perGuild: [number, number][] = [];   // hidden text channels, all hidden
            (d.guilds ?? []).forEach((g: any, i: number) => {
                const self = (d.merged_members?.[i] ?? []).find((m: any) => (m.user_id ?? m.user?.id) === me);
                const before = hidden.size;
                const at = revealGuild(g, me, self?.roles ?? rolesFromStore(g.id, me));
                for (const k of at) places.push(["guilds", i, "channels", k]);
                if (at.length) one = g.channels[at[0]].id;
                const n = hidden.size - before;
                if (n) perGuild.push([at.filter(k => g.channels[k].type === 0).length, n]);
            });
            if (one) {
                console.info(`ShowHiddenChannels: ${hidden.size} hidden channel(s) shown`);
                perGuild.sort((a, b) => b[0] - a[0]);
                console.info(`ShowHiddenChannels: by server (text/all) ${perGuild.slice(0, 12).map(([t, n]) => `${t}/${n}`).join(", ")}`);
            }
            ready.shown = one;
            return one ? onlyChanged(places) : undefined;
        },
        GUILD_CREATE(d: any) { return this.onGuild(d); },
        INITIAL_GUILD(d: any) { return this.onGuild(d); },
        CHANNEL_CREATE(d: any) { return this.onChannel(d); },
        CHANNEL_UPDATE(d: any) { return this.onChannel(d); },
        CHANNEL_DELETE(d: any) { hidden.delete(d?.id); pending.delete(d?.id); },
        GUILD_DELETE(d: any) {
            if (!d?.id || d.unavailable) return;   // an outage: the guild comes back with a GUILD_CREATE
            for (const [id, c] of [...hidden]) if (c?.guild_id === d.id) hidden.delete(id);
            unqueue((_, p) => p.guild === d.id);
        },
    },

    // Nothing is sent to Discord for a hidden channel. A click on a hidden voice or stage channel's
    // row would join it: the request goes back to the channel you are in (or none). One an admin
    // moved you into is the one you are in, so it stays.
    gatewaySend: {
        VOICE_STATE_UPDATE(d: any) {
            const id = d?.channel_id;
            if (!id || !hidden.has(id)) return;
            const cur = SelectedChannelStore.getVoiceChannelId() ?? null;
            if (cur === id) return;
            console.info("ShowHiddenChannels: not joining a hidden voice channel");
            const ch = cur && ChannelStore.getChannel(cur);
            return { ...d, channel_id: cur, guild_id: ch ? ch.guild_id ?? null : d.guild_id };   // a call: no guild
        },
    },

    // Typing, sending, acking and new forum posts in a hidden channel, and (as Vencord) fetching its
    // messages. A blocked request is never started: Phoenix waits on it. One fetch still goes out:
    // that of the channel just selected while the plugin didn't know it as hidden yet (no lock
    // screen from the select), whose refusal opens the lock screen (httpResponse below).
    httpBlock: {
        "GET /channels/:id/messages"({ path }: { path: string; }) {
            const id = channelOf(path);
            if (!id || !hidden.has(id)) return false;
            return !(id === selected.id && !selected.opened && now() - selected.at <= SELECT_WINDOW_MS);
        },
        "POST /channels/:id/messages": ({ path }: { path: string; }) => inHidden(path),
        "POST /channels/:id/typing": ({ path }: { path: string; }) => inHidden(path),
        "POST /channels/:id/messages/:id/ack": ({ path }: { path: string; }) => inHidden(path),
        "POST /channels/:id/threads": ({ path }: { path: string; }) => inHidden(path),
    },

    onGuild(d: any) {
        // Before READY (2.0.101989's INITIAL_GUILD) who you are isn't known yet. Phoenix keeps what
        // this frame carries, so it is changed now: as the account of the last login, when the
        // guild's members include that account (your own member comes with the guild). Otherwise
        // it goes on as it came, and is revealed from the stores once READY is through (flux below).
        const current = UserStore.getCurrentUser()?.id;
        const me = current ?? settings.store.lastUser;
        const self = me ? (d?.members ?? []).find((m: any) => m.user?.id === me) : undefined;
        if (!current && !self) return;
        // The guild's channels come afresh: what was revealed before is replaced.
        for (const [id, c] of [...hidden]) if (c?.guild_id === d.id) hidden.delete(id);
        unqueue((_, p) => p.guild === d.id);
        const before = hidden.size;
        const at = revealGuild(d, me!, self?.roles ?? rolesFromStore(d.id, me!));
        if (!at.length) return;
        console.info(`ShowHiddenChannels: ${hidden.size - before} hidden channel(s) shown in a server`);
        return onlyChanged(at.map(k => ["channels", k]));
    },

    onChannel(d: any) {
        if (d?.id) pending.delete(d.id);   // Discord's newer data replaces what was queued
        const me = UserStore.getCurrentUser()?.id;
        const g = d?.guild_id && GuildStore.getGuild(d.guild_id);
        if (!me || !g) return;
        const info = { id: g.id, ownerId: g.owner_id, roles: g.roles ?? {} };
        return reveal(d, info, me, rolesFromStore(g.id, me), storeHasUsers(g.id)) ? d : undefined;
    },

    // Vencord shows the lock screen in place of the chat, with no message box; Phoenix keeps its box,
    // so what is sent there is refused (Discord would refuse it anyway, after showing it as failed).
    refuseSend(channelId: string) {
        if (!hidden.has(channelId)) return false;
        sendBotMessage(channelId, { content: "You can't send messages in a hidden channel." });
        return true;
    },

    channelListName(channel: any, name: string) {
        if (!hidden.has(channel?.id)) return;
        if (settings.store.showMode === ShowMode.HiddenIconWithMutedStyle) return [name, " ", <PhoenixIcon name="EyeSlash" />];
        return [<PhoenixIcon name="Lock" />, " ", name];
    },

    flux: {
        // READY goes to Phoenix as Discord sent it when Cinder ran out of time, when a plugin after this one failed, and when
        // this one hadn't started yet. Then the hidden channels come from the stores, as when the plugin is turned on.
        // The same can happen to the server that came before READY, or READY says you are another account than it was changed
        // for: there the stores are looked at each time.
        READY({ sessionId }: { sessionId?: string; }) {
            let only: string[] | undefined;
            if (sessionId === ready.session) {
                ready.stored = true;
                if (ready.shown ? revealed(ChannelStore.getChannel(ready.shown), UserStore.getCurrentUser()?.id) : ready.shown === "") only = ready.ahead;
            } else if (!ready.stored) return;   // a newer one is on its way
            if (!only) console.info("ShowHiddenChannels: Discord got its list of channels without the hidden ones, they follow now");
            if (!only || only.length) setTimeout(() => revealAll(true, only), BATCH_MS);
        },
        CHANNEL_SELECT({ channelId }: { channelId?: string | null; }) {
            const id = channelId ?? null;
            if (id !== selected.id) {
                const guild = id ? ChannelStore.getChannel(id)?.guild_id : undefined;
                const seen = !!guild && seenIn.get(guild) === id && guild !== selected.guild;
                if (guild && !seen) seenIn.delete(guild);
                selected = { id, guild, at: now(), opened: seen };
            }
            if (id && hidden.has(id) && !selected.opened) showLockOnce(id);
        },
    },

    httpResponse: {
        // Discord refused the messages of the channel just opened (one the select above didn't know
        // as hidden yet). A fetch long after the select (a background one) opens nothing.
        "GET /channels/:id/messages"(_body: any, { path, status }: { path: string; status: number; }) {
            if (status !== 403) return;
            const id = /\/channels\/(\d+)\/messages(?:[?/]|$)/.exec(path)?.[1];
            if (!id || id !== selected.id || selected.opened || !hidden.has(id) || now() - selected.at > SELECT_WINDOW_MS) return;
            showLockOnce(id);
        },
    },

    contextMenus: {
        "channel-context"(children: any[], { channel }: any) {
            if (!channel?.id || !hidden.has(channel.id)) return;
            children.push(<Menu.MenuItem id="vc-shc-info" label="Hidden Channel Info" icon="Lock" freshNavAction action={() => openLockScreen(channel.id)} />);
        },
    },
});
