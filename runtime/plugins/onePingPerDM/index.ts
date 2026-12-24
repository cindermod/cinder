/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's OnePingPerDM (Devs.ProffDea).
 * Vencord patches the notification store; Cinder marks later DM messages as silent
 * (SUPPRESS_NOTIFICATIONS) while the DM already has unread messages, so Phoenix does not ping.
 * Unread state is tracked from what arrives after Discord starts.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, ReadStateStore, UserStore } from "@webpack/common";

const DM = 1, GROUP_DM = 3;
const SUPPRESS_NOTIFICATIONS = 1 << 12;

const settings = definePluginSettings({
    channelToAffect: {
        type: OptionType.SELECT,
        description: "Select the type of DM for the plugin to affect",
        options: [
            { label: "Both", value: "both_dms", default: true },
            { label: "User DMs", value: "user_dm" },
            { label: "Group DMs", value: "group_dm" },
        ]
    },
    allowMentions: {
        type: OptionType.BOOLEAN,
        description: "Receive audio pings for @mentions",
        default: false,
    },
    allowEveryone: {
        type: OptionType.BOOLEAN,
        description: "Receive audio pings for @everyone and @here in group DMs",
        default: false,
    },
});

export default definePlugin({
    name: "OnePingPerDM",
    description: "If unread messages are sent by a user in DMs multiple times, you'll only receive one audio ping. Read the messages to reset the limit",
    authors: [Devs.ProffDea],
    privacy: [],
    security: [],
    settings,

    isPrivateChannelRead(message: any) {
        const channelType = message.channel_type ?? ChannelStore.getChannel(message.channel_id)?.type;
        const me = UserStore.getCurrentUser()?.id;
        if (
            (channelType !== DM && channelType !== GROUP_DM) ||
            (channelType === DM && settings.store.channelToAffect === "group_dm") ||
            (channelType === GROUP_DM && settings.store.channelToAffect === "user_dm") ||
            (settings.store.allowMentions && message.mentions?.some(m => (m.id ?? m) === me)) ||
            (settings.store.allowEveryone && message.mention_everyone)
        ) {
            return true;
        }
        // Runs before the store sees this message: the DM is "read" if nothing is unread yet.
        return !ReadStateStore.hasUnread(message.channel_id);
    },

    gateway: {
        MESSAGE_CREATE(d) {
            if (!d?.channel_id || d.guild_id || d.author?.id === UserStore.getCurrentUser()?.id) return;
            if (this.isPrivateChannelRead(d)) return;
            d.flags = (d.flags ?? 0) | SUPPRESS_NOTIFICATIONS;
            return d;
        },
    },
});
