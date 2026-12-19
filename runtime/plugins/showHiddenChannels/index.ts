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
 * no messages: Discord still refuses to send them. Phoenix has no slot for Vencord's lock icon,
 * so hidden channels get a prefix on their name instead.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMemberStore, GuildStore, UserStore } from "@webpack/common";

// Vencord's values, so a Vencord settings import carries the choice over.
const enum ChannelFilter { All, VoiceChannels, VoiceChannelsWithUsers }
const enum ShowMode { LockIcon, HiddenIconWithMutedStyle }

export const settings = definePluginSettings({
    channelFilter: {
        description: "Which hidden channels to show. Other hidden channels only show their name and topic if Discord didn't hide them, but in voice channels you can still see who's connected.",
        type: OptionType.SELECT,
        options: [
            { label: "All hidden channels", value: ChannelFilter.All, default: true },
            { label: "Only voice and stage channels", value: ChannelFilter.VoiceChannels },
            { label: "Only voice and stage channels with users connected", value: ChannelFilter.VoiceChannelsWithUsers },
        ],
        restartNeeded: true
    },
    showMode: {
        description: "The mode used to display hidden channels (Phoenix: both use the name prefix below).",
        type: OptionType.SELECT,
        options: [
            { label: "Plain style with Lock Icon instead", value: ShowMode.LockIcon, default: true },
            { label: "Muted style with hidden eye icon on the right", value: ShowMode.HiddenIconWithMutedStyle },
        ],
        restartNeeded: true
    },
    namePrefix: {
        description: "Put in front of hidden channels' names (Cinder: stands in for the lock icon). Empty for none.",
        type: OptionType.STRING,
        default: "🔒 ",
        restartNeeded: true
    },
});

const VIEW_CHANNEL = 1n << 10n;
const ADMINISTRATOR = 1n << 3n;
const VOICE_TYPES = new Set([2, 13]);
const big = (v: any) => { try { return BigInt(v ?? 0); } catch { return 0n; } };

function canView(channel: any, guild: { id: string; ownerId?: string; roles: Record<string, any>; }, me: string, myRoles: string[]) {
    if (guild.ownerId === me) return true;
    let perms = big(guild.roles[guild.id]?.permissions);
    for (const r of myRoles) perms |= big(guild.roles[r]?.permissions);
    if (perms & ADMINISTRATOR) return true;
    const ows: any[] = channel.permission_overwrites ?? [];
    const everyone = ows.find(o => o.id === guild.id);
    if (everyone) perms = (perms & ~big(everyone.deny)) | big(everyone.allow);
    let allow = 0n, deny = 0n;
    for (const o of ows) if (o.type === 0 && o.id !== guild.id && myRoles.includes(o.id)) { allow |= big(o.allow); deny |= big(o.deny); }
    perms = (perms & ~deny) | allow;
    const mine = ows.find(o => o.type === 1 && o.id === me);
    if (mine) perms = (perms & ~big(mine.deny)) | big(mine.allow);
    return (perms & VIEW_CHANNEL) !== 0n;
}

function wanted(channel: any, voiceStates: any[] | undefined) {
    switch (settings.store.channelFilter) {
        case ChannelFilter.VoiceChannels: return VOICE_TYPES.has(channel.type);
        case ChannelFilter.VoiceChannelsWithUsers:
            return VOICE_TYPES.has(channel.type) && !!voiceStates?.some(v => v.channel_id === channel.id);
        default: return true;
    }
}

// Changes `channel` in place; true if it was hidden and is now shown.
function reveal(channel: any, guild: any, me: string, myRoles: string[], voiceStates?: any[]) {
    if (!channel || channel.type === 4 && settings.store.channelFilter !== ChannelFilter.All) return false;
    if (canView(channel, guild, me, myRoles) || !wanted(channel, voiceStates)) return false;
    const ows = channel.permission_overwrites ??= [];
    const mine = ows.find((o: any) => o.type === 1 && o.id === me);
    if (mine) {
        mine.deny = String(big(mine.deny) & ~VIEW_CHANNEL);
        mine.allow = String(big(mine.allow) | VIEW_CHANNEL);
    } else {
        ows.push({ id: me, type: 1, allow: String(VIEW_CHANNEL), deny: "0" });
    }
    const prefix = settings.store.namePrefix;
    if (prefix && typeof channel.name === "string" && !channel.name.startsWith(prefix)) channel.name = prefix + channel.name;
    hidden.add(channel.id);
    return true;
}

export const hidden = new Set<string>();

function guildInfo(g: any) {
    const roles = Object.fromEntries((g.roles ?? g.properties?.roles ?? []).map((r: any) => [r.id, r]));
    return { id: g.id, ownerId: g.owner_id ?? g.properties?.owner_id, roles };
}

function revealGuild(g: any, me: string, myRoles: string[]) {
    if (!g?.channels) return false;
    const info = guildInfo(g);
    let any = false;
    for (const c of g.channels) any = reveal(c, info, me, myRoles, g.voice_states) || any;
    return any;
}

function rolesFromStore(guildId: string, me: string) {
    return GuildMemberStore.getMember(guildId, me)?.roles ?? [];
}

export default definePlugin({
    name: "ShowHiddenChannels",
    description: "Shows hidden channels. Discord heavily limited this functionality.",
    authors: [Devs.BigDuck, Devs.AverageReactEnjoyer, Devs.D3SOX, Devs.Ven, Devs.Nuckyz, Devs.Nickyux, Devs.Rini],
    tags: ["Servers", "Utility"],
    settings,

    start() {
        // Cinder stored this choice as "all" / "voice" / "voiceWithUsers" before it used Vencord's values.
        const old = { all: ChannelFilter.All, voice: ChannelFilter.VoiceChannels, voiceWithUsers: ChannelFilter.VoiceChannelsWithUsers }[settings.store.channelFilter as any];
        if (old !== undefined) settings.store.channelFilter = old;
    },

    gateway: {
        READY(d: any) {
            const me = d?.user?.id;
            if (!me) return;
            let any = false;
            (d.guilds ?? []).forEach((g: any, i: number) => {
                const self = (d.merged_members?.[i] ?? []).find((m: any) => (m.user_id ?? m.user?.id) === me);
                any = revealGuild(g, me, self?.roles ?? rolesFromStore(g.id, me)) || any;
            });
            if (any) console.info(`ShowHiddenChannels: ${hidden.size} hidden channel(s) shown`);
            return any ? d : undefined;
        },
        GUILD_CREATE(d: any) { return this.onGuild(d); },
        INITIAL_GUILD(d: any) { return this.onGuild(d); },
        CHANNEL_CREATE(d: any) { return this.onChannel(d); },
        CHANNEL_UPDATE(d: any) { return this.onChannel(d); },
    },

    onGuild(d: any) {
        const me = UserStore.getCurrentUser()?.id;
        if (!me) return;
        const self = (d.members ?? []).find((m: any) => m.user?.id === me);
        const before = hidden.size;
        if (!revealGuild(d, me, self?.roles ?? rolesFromStore(d.id, me))) return;
        console.info(`ShowHiddenChannels: ${hidden.size - before} hidden channel(s) shown in ${d.id}`);
        return d;
    },

    onChannel(d: any) {
        const me = UserStore.getCurrentUser()?.id;
        const g = d?.guild_id && GuildStore.getGuild(d.guild_id);
        if (!me || !g) return;
        const info = { id: g.id, ownerId: g.owner_id, roles: g.roles ?? {} };
        return reveal(d, info, me, rolesFromStore(g.id, me)) ? d : undefined;
    },
});
