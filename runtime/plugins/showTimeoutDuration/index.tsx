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

// Discord's CountDown with showUnits and stopAtOneSec: "1d 2h 3m 4s", leading zero units left out.
function countdown(deadline: number) {
    let s = Math.max(1, Math.floor((deadline - Date.now()) / 1000));
    const parts: string[] = [];
    for (const [unit, len] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
        const n = Math.floor(s / len);
        s -= n * len;
        if (n || parts.length || unit === "s") parts.push(`${n}${unit}`);
    }
    return parts.join(" ");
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
