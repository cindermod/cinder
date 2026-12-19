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
 * plugin's native.cpp (Vencord's shouldSkip rule); for "currentServer" it is sent every
 * server's emoji ids and the selected server. Windows only, and not on Discord 2.0.101321 (its row drop is not
 * found there).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { EmojiStore, GuildStore, SelectedGuildStore } from "@webpack/common";

type Guilds = { selected: string | null; guilds?: Record<string, string[]>; };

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

// Every server's custom emoji ids and the selected server, for "currentServer": the native side
// keeps the emoji of the server the search runs for (Vencord: the channel's guild), falling back
// to the selected one (none in a DM: every server emoji is skipped).
export function guildEmojis(): Guilds {
    const guilds: Record<string, string[]> = {};
    for (const id of Object.keys(GuildStore.getGuilds()))
        guilds[id] = EmojiStore.getGuildEmoji(id).map((e: { id: string; }) => String(e.id));
    return { selected: SelectedGuildStore.getGuildId() ?? null, guilds };
}

function sync() {
    Native?.setGuilds?.(guildEmojis());
}

// A channel switch changes only the selected server.
function selectChannel() {
    Native?.setGuilds?.({ selected: SelectedGuildStore.getGuildId() ?? null });
}

export default definePlugin({
    name: "NoServerEmojis",
    authors: [Devs.UlyssesZhan],
    description: "Do not show server emojis in the autocomplete menu.",
    tags: ["Emotes", "Servers"],
    settings,

    start: sync,
    stop() {
        Native?.setGuilds?.({ selected: null, guilds: {} });
    },
    flux: {
        CHANNEL_SELECT: selectChannel,
        GUILD_EMOJIS_UPDATE: sync,
        GUILD_CREATE: sync,
        GUILD_DELETE: sync,
        CONNECTION_OPEN: sync,
    },
});
