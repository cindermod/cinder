/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's UserVoiceShow (Devs.Nuckyz, Devs.LordElias).
 *
 * Phoenix has no slot next to names in messages, profiles or the member list, so while
 * "showInMessages" is on, a message whose author is in a voice channel gets a menu item saying
 * where, with the same rules as Vencord's indicator and tooltip: "In Voice Chat: <channel>
 * (<server>)" with who else is there, "In a hidden voice channel" when you cannot see it (only
 * while ShowHiddenChannels is on, otherwise nothing is shown), a lock when you cannot see or
 * join it, and the author's mute/deafen state. Opening or joining the channel from there needs
 * Phoenix's navigation, which Cinder cannot drive yet. The profile and member list settings are
 * kept for Vencord settings compatibility; Phoenix has no place for them yet.
 */

import { definePluginSettings, Settings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, GuildStore, Menu, PermissionsBits, PermissionStore, RelationshipStore, UserStore, VoiceStateStore } from "@webpack/common";

const settings = definePluginSettings({
    showInUserProfileModal: {
        type: OptionType.BOOLEAN,
        description: "Show a user's Voice Channel indicator in their profile next to the name",
        default: true,
        restartNeeded: true
    },
    showInMemberList: {
        type: OptionType.BOOLEAN,
        description: "Show a user's Voice Channel indicator in the member and DMs list",
        default: true,
        restartNeeded: true
    },
    showInMessages: {
        type: OptionType.BOOLEAN,
        description: "Show a user's Voice Channel indicator in messages",
        default: true,
        restartNeeded: true
    }
});

const userName = (id: string) => {
    const u = UserStore.getUser(id);
    return u ? RelationshipStore.getNickname(id) || u.globalName || u.username : undefined;
};

function channelName(channel: any) {
    if (channel.guild_id) return `${channel.name} (${GuildStore.getGuild(channel.guild_id)?.name ?? "?"})`;
    if (channel.name) return channel.name;
    return (channel.recipients ?? []).map(userName).filter(Boolean).join(", ") || "Call";
}

// Vencord's VoiceChannelIndicator + VoiceChannelTooltip as one line.
function VoiceChannelIndicator(userId: string) {
    const voiceState = VoiceStateStore.getVoiceStateForUser(userId);
    const channelId = voiceState?.channelId;
    const channel = channelId == null ? undefined : ChannelStore.getChannel(channelId);
    if (channel == null) return null;

    const isMuted = voiceState.mute || voiceState.selfMute || false;
    const isDeaf = voiceState.deaf || voiceState.selfDeaf || false;

    const isDM = channel.isDM() || channel.isGroupDM();
    const canView = isDM || PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
    if (!canView && !Settings.plugins.ShowHiddenChannels.enabled) return null;

    const isLocked = !isDM && (!canView || !PermissionStore.can(PermissionsBits.CONNECT, channel));

    let heading = "In Voice Chat";
    if (!canView) heading = `In a hidden ${channel.type === 13 ? "stage" : "voice"} channel`;

    const others = Object.keys(VoiceStateStore.getVoiceStatesForChannel(channel.id))
        .filter(id => id !== userId).map(userName).filter(Boolean) as string[];
    const state = isDeaf ? " (deafened)" : isMuted ? " (muted)" : "";
    const withText = others.length
        ? ` with ${others.slice(0, 3).join(", ")}${others.length > 3 ? ` +${others.length - 3}` : ""}`
        : "";

    return {
        label: `${heading}${state}: ${channelName(channel)}${withText}`,
        icon: isLocked ? "VoiceLock" : isDeaf ? "HeadphonesSlash" : isMuted ? "MicrophoneSlash" : "VoiceNormal",
    };
}

export default definePlugin({
    name: "UserVoiceShow",
    description: "Shows an indicator when a user is in a Voice Channel",
    requires: ["gateway.servers"],
    tags: ["Voice", "Appearance", "Friends"],
    authors: [Devs.Nuckyz, Devs.LordElias],
    settings,

    contextMenus: {
        message(children, { message }) {
            if (!settings.store.showInMessages || !message?.author?.id) return;
            const indicator = VoiceChannelIndicator(message.author.id);
            if (!indicator) return;
            children.push(<Menu.MenuItem id="vc-uvs-indicator" label={indicator.label} icon={indicator.icon} />);
        },
    },

    VoiceChannelIndicator
});
