/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShowTimeoutDuration (Devs.Ven, Devs.Sqaaakoi).
 *
 * Phoenix has no slot next to the timeout icon of a message, so the remaining time is shown as a
 * message menu item instead, on messages whose author is timed out right now (as Vencord only
 * adds it where Discord shows the timeout icon). "displayStyle" picks the wording: the tooltip's
 * sentence ("{username} has {countdown} remaining in timeout.") or the short inline text
 * ("{countdown} timeout remaining"). The time is read from the author's member data Cinder has
 * seen (messages from the gateway, member lists, member updates).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, Menu } from "@webpack/common";

const enum DisplayStyle {
    Tooltip = "tooltip",
    Inline = "ssalggnikool"
}

const settings = definePluginSettings({
    displayStyle: {
        description: "How to display the timeout duration",
        type: OptionType.SELECT,
        options: [
            { label: "In the Tooltip", value: DisplayStyle.Tooltip },
            { label: "Next to the timeout icon", value: DisplayStyle.Inline, default: true },
        ],
    }
});

// Discord's CountDown with showUnits and stopAtOneSec: "05h 03m 09s", or "1d 00h 00m 05s" with days.
// Only the days are left out when zero; within 1.2s of the end it stays at 01s.
function countdown(deadline: number) {
    let left = deadline - Date.now();
    const units: [string, number][] = [["d", 86400000], ["h", 3600000], ["m", 60000], ["s", 1000]];
    const values = left < 1200 ? [0, 0, 0, 1] : units.map(([, ms]) => { const n = Math.floor(left / ms); left -= n * ms; return n; });
    const parts = values.map((n, i) => `${n < 10 ? "0" : ""}${n}${units[i][0]}`);
    return (values[0] ? parts : parts.slice(1)).join(" ");
}

function renderTimeout(message: any, inline: boolean) {
    const guildId = ChannelStore.getChannel(message.channel_id)?.guild_id ?? message.guild_id;
    if (!guildId || !message.author?.id) return null;

    const member = GuildMemberStore.getMember(guildId, message.author.id);
    const until = Date.parse(member?.communicationDisabledUntil ?? member?.communication_disabled_until ?? "");
    if (!(until > Date.now())) return null;

    return inline
        ? `${countdown(until)} timeout remaining`
        : `${message.author.username} has ${countdown(until)} remaining in timeout.`;
}

export default definePlugin({
    name: "ShowTimeoutDuration",
    description: "Shows how much longer a user's timeout will last, either in the timeout icon tooltip or next to it",
    tags: ["Servers", "Utility"],
    authors: [Devs.Ven, Devs.Sqaaakoi],
    privacy: [],
    security: [],

    settings,

    contextMenus: {
        message(children, { message }) {
            if (!message?.channel_id) return;
            const text = renderTimeout(message, settings.store.displayStyle !== DisplayStyle.Tooltip);
            if (!text) return;
            children.push(<Menu.MenuItem id="vc-std-timeout" label={text} icon="ClockX" />);
        },
    },
});
