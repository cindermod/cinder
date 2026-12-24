/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoServerEmojis (Devs.UlyssesZhan).
 *
 * What it does on Phoenix: server emoji are left out of the ":" emoji autocomplete, as Vencord's
 * skips them in the autocomplete search. The autocomplete is native, so the rows are removed in this
 * plugin's native.cpp (Vencord's shouldSkip rule); for "currentServer" it is sent each
 * server's emoji ids and channels and the selected server. Windows and Linux, and not on Discord 2.0.101321 (its row drop is not
 * found there).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, EmojiStore, GuildStore, SelectedGuildStore } from "@webpack/common";

type Guild = { emojis: string[]; channels: string[]; };
type Guilds = { selected?: string | null; guilds?: Record<string, Guild | null>; replace?: boolean; };

// Absent where the native side is not built (macOS): the plugin then does nothing.
const Native = VencordNative.pluginHelpers.NoServerEmojis as { setGuilds?(guilds: Guilds): void; } | undefined;

const settings = definePluginSettings({
    shownEmojis: {
        description: "The types of emojis to show in the autocomplete menu.",
        type: OptionType.SELECT,
        default: "onlyUnicode",
        options: [
            { label: "Only unicode emojis", value: "onlyUnicode" },
            { label: "Unicode emojis and server emojis from current server", value: "currentServer" },
            { label: "Unicode emojis and all server emojis (Discord default)", value: "all" }
        ]
    }
});

// For "currentServer" the native side keeps the emoji of the server of the channel the search runs
// in, as Vencord does: it gets each server's emoji ids and its channels (to tell the channel's
// server), and the selected server for channels it does not know (none in a DM: every server
// emoji is skipped). Servers without custom emoji are left out.
export function guildEntry(id: string): Guild | null {
    const emojis = EmojiStore.getGuildEmoji(id).map((e: { id: string; }) => String(e.id));
    if (!emojis.length) return null;
    return { emojis, channels: Object.keys(ChannelStore.getMutableGuildChannelsForGuild(id) ?? {}) };
}

export function allGuilds(): Guilds {
    const guilds: Record<string, Guild> = {};
    for (const id of Object.keys(GuildStore.getGuilds())) {
        const g = guildEntry(id);
        if (g) guilds[id] = g;
    }
    return { selected: SelectedGuildStore.getGuildId() ?? null, guilds, replace: true };
}

const send = (g: Guilds) => Native?.setGuilds?.(g);
const sync = () => { if (Native?.setGuilds) send(allGuilds()); };
// One server changed (joined, its emoji or channels): only that one is sent again.
const syncGuild = (id: string | undefined | null) => { if (id && Native?.setGuilds) send({ guilds: { [id]: guildEntry(id) } }); };
type Ev = { id?: string; guildId?: string; guild_id?: string; guild?: { id?: string; unavailable?: boolean; }; channel?: { guild_id?: string; }; };

export default definePlugin({
    name: "NoServerEmojis",
    authors: [Devs.UlyssesZhan],
    requires: ["hook.NoServerEmojis"],   // its native.cpp does the work
    privacy: [],
    security: [],
    description: "Do not show server emojis in the autocomplete menu.",
    tags: ["Emotes", "Servers"],
    settings,

    // For hosts that ask for it as a value: phones. On desktop native.cpp does it.
    choices: { "emojis.shown": () => ({ onlyUnicode: "unicode", currentServer: "currentServer" })[settings.store.shownEmojis as string] },

    start: sync,
    stop() {
        send({ selected: null, guilds: {}, replace: true });
    },
    flux: {
        // A channel switch changes only the selected server.
        CHANNEL_SELECT: () => send({ selected: SelectedGuildStore.getGuildId() ?? null }),
        GUILD_EMOJIS_UPDATE: (e: Ev) => syncGuild(e.guildId ?? e.guild_id),
        GUILD_CREATE: (e: Ev) => syncGuild(e.guild?.id ?? e.id),
        GUILD_DELETE: (e: Ev) => { const id = e.guild?.id ?? e.id; if (id && !e.guild?.unavailable) send({ guilds: { [id]: null } }); },
        CHANNEL_CREATE: (e: Ev) => syncGuild(e.channel?.guild_id ?? e.guildId),
        CHANNEL_DELETE: (e: Ev) => syncGuild(e.channel?.guild_id ?? e.guildId),
        THREAD_CREATE: (e: Ev) => syncGuild(e.channel?.guild_id ?? e.guildId),
        THREAD_DELETE: (e: Ev) => syncGuild(e.channel?.guild_id ?? e.guildId),
        CONNECTION_OPEN: sync,
    },
});
