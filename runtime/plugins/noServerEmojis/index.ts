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
 * plugin's native.cpp (Vencord's shouldSkip rule); for "currentServer" it is sent the
 * selected server's emoji ids. Windows only, and not on Discord 2.0.101321 (its row drop is not
 * found there).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { EmojiStore, SelectedGuildStore } from "@webpack/common";

const Native = VencordNative.pluginHelpers.NoServerEmojis as {
    setGuildEmojis(ids: string[]): void;
};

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

// The selected server's emoji ids, for "currentServer" (none in DMs: every server emoji is skipped).
export function currentGuildEmojiIds(): string[] {
    const guildId = SelectedGuildStore.getGuildId();
    return guildId ? EmojiStore.getGuildEmoji(guildId).map((e: { id: string; }) => String(e.id)) : [];
}

function sync() {
    Native.setGuildEmojis(currentGuildEmojiIds());
}

export default definePlugin({
    name: "NoServerEmojis",
    authors: [Devs.UlyssesZhan],
    description: "Do not show server emojis in the autocomplete menu.",
    tags: ["Emotes", "Servers"],
    settings,

    start: sync,
    stop() {
        Native.setGuildEmojis([]);
    },
    flux: {
        CHANNEL_SELECT: sync,
        GUILD_EMOJIS_UPDATE: sync,
        GUILD_CREATE: sync,
        CONNECTION_OPEN: sync,
    },
});
