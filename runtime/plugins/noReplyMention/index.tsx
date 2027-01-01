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

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { ChannelStore, GuildMemberStore, MessageStore } from "@webpack/common";

const settings = definePluginSettings({
    userList: {
        description:
            "List of user ids to allow or exempt pings for (separated by commas or spaces)",
        type: OptionType.STRING,
        default: "1234567890123445,1234567890123445",
        multiline: true
    },
    roleList: {
        description:
            "List of role ids to allow or exempt pings for (separated by commas or spaces)",
        type: OptionType.STRING,
        default: "1234567890123445,1234567890123445",
        multiline: true
    },
    shouldPingListed: {
        description: "Behaviour",
        type: OptionType.SELECT,
        options: [
            {
                label: "Do not ping the listed users / roles",
                value: false,
            },
            {
                label: "Only ping the listed users / roles",
                value: true,
                default: true,
            },
        ],
    },
    inverseShiftReply: {
        description: "Let Shift invert the suggested mention in a double-click reply when MessageClickActions does not require a modifier. Your lists still apply when sending.",
        type: OptionType.BOOLEAN,
        default: false,
    }
});

const listed = (ids: string, id: string) => !!id && ids.split(/[,\s]+/).includes(id);

export default definePlugin({
    name: "NoReplyMention",
    description: "Disables reply pings by default",
    tags: ["Chat", "Notifications"],
    authors: [Devs.DustyAngel47, Devs.rae, Devs.pylix, Devs.outfoxxed],
    privacy: [],
    security: [],
    settings,

    shouldMention(message: Message, isHoldingShift: boolean) {
        let isListed = listed(settings.store.userList, message.author.id);

        const channel = ChannelStore.getChannel(message.channel_id);
        if (channel?.guild_id && !isListed) {
            const roles = GuildMemberStore.getMember(channel.guild_id, message.author.id)?.roles;
            isListed = !!roles && roles.some(role => listed(settings.store.roleList, role));
        }

        const isExempt = settings.store.shouldPingListed ? isListed : !isListed;
        return settings.store.inverseShiftReply ? isHoldingShift !== isExempt : !isHoldingShift && isExempt;
    },

    // Phoenix exposes the final reply request, without the Shift key. A list can suppress a
    // ping, but must never turn one back on after the user has switched it off.
    onBeforeMessageSend(channelId, _msg, options) {
        const ref = options.messageReference;
        if (!ref?.messageId || !options.allowedMentions || options.allowedMentions.repliedUser === false) return;
        const replied = MessageStore.getMessage(ref.channelId ?? channelId, ref.messageId);
        if (!replied?.author) return;
        options.allowedMentions.repliedUser = this.shouldMention(replied, false);
    },

    patches: [
        {
            find: 'source:"message-actions"',
            replacement: {
                match: /:(\i),shouldMention:!(\i)\.shiftKey/,
                replace: ":$1,shouldMention:$self.shouldMention($1,$2.shiftKey)"
            }
        }
    ],
});
