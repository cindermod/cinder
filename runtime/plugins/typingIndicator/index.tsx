/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's TypingIndicator (Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi).
 * Phoenix draws the channel list itself, so the indicator goes after the channel's name through
 * Cinder's channelListName hook: up to three avatars and Discord's three typing dots, drawn inside the text
 * (the dots don't move, and there is no tooltip). Where a system can't draw pictures in text there are
 * only the dots. Same rules as Vencord: yourself is never shown; muted
 * channels, the open channel, blocked and ignored users are optional.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { requestRedraw } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, RelationshipStore, SelectedChannelStore, TypingStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

const enum IndicatorMode {
    Dots = 1 << 0,
    Avatars = 1 << 1
}

const settings = definePluginSettings({
    includeCurrentChannel: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for the currently selected channel",
        default: true
    },
    includeMutedChannels: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for muted channels.",
        default: false
    },
    includeIgnoredUsers: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for ignored users.",
        default: false
    },
    includeBlockedUsers: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the typing indicator for blocked users.",
        default: false
    },
    indicatorMode: {
        type: OptionType.SELECT,
        description: "How should the indicator be displayed?",
        options: [
            { label: "Avatars and animated dots", value: IndicatorMode.Dots | IndicatorMode.Avatars, default: true },
            { label: "Animated dots", value: IndicatorMode.Dots },
            { label: "Avatars", value: IndicatorMode.Avatars },
        ],
    }
});

// Discord's ThreeDots (dotRadius 3), drawn in the row's text colour.
function TypingDots() {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24">
            <circle cx="4" cy="12" r="3" fill="currentColor" />
            <circle cx="12" cy="12" r="3" fill="currentColor" />
            <circle cx="20" cy="12" r="3" fill="currentColor" />
        </svg>
    );
}

// Cinder keeps a place for every picture it has drawn in text, 240 for all plugins, so only this many
// people get an avatar until Discord restarts. The others get the dots.
const MAX_AVATARS = 60;
const seen = new Set<string>();

// 32 px as TypingTweaks has it, so the two share a picture. Fitted into the line.
function avatar(id: string, guildId: string) {
    if (!seen.has(id) && seen.size >= MAX_AVATARS) return "";
    const url = UserStore.getUser(id)?.getAvatarURL?.(guildId, 32);
    const marker = url ? (globalThis as any).__native.imageMarker?.(url, 32, 32, 16, true) ?? "" : "";
    if (marker) seen.add(id);
    return marker;
}

function onTypingChange() { requestRedraw(); }

export default definePlugin({
    name: "TypingIndicator",
    description: "Adds an indicator if someone is typing on a channel.",
    tags: ["Notifications", "Appearance", "Servers"],
    authors: [Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi],
    settings,

    start() { TypingStore.addChangeListener(onTypingChange); },
    stop() { TypingStore.removeChangeListener(onTypingChange); requestRedraw(); },

    channelListName(channel: any, name: string) {
        const channelId = channel.id;
        const guildId = channel.guild_id ?? ChannelStore.getChannel(channelId)?.guild_id;
        if (!settings.store.includeMutedChannels && UserGuildSettingsStore.isChannelMuted(guildId, channelId)) return;
        if (!settings.store.includeCurrentChannel && SelectedChannelStore.getChannelId() === channelId) return;

        const myId = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channelId)).filter(id =>
            id !== myId
            && !(RelationshipStore.isBlocked(id) && !settings.store.includeBlockedUsers)
            && !(RelationshipStore.isIgnored(id) && !settings.store.includeIgnoredUsers)
        );
        if (!ids.length) return;

        const mode = settings.store.indicatorMode;
        const avatars = mode & IndicatorMode.Avatars ? ids.slice(0, 3).map(id => avatar(id, guildId)).join("") : "";
        return [name, " ", avatars, (mode & IndicatorMode.Dots || !avatars) && <TypingDots />];
    },
});
