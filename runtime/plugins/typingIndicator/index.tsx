/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's TypingIndicator (Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi).
 * Phoenix draws the channel list itself, so the indicator goes after the channel's name through
 * Cinder's channelListName hook: up to three avatars and Discord's three typing dots, drawn inside the text
 * (the dots don't move, and there is no tooltip). Whoever's picture isn't there gets the dots: while it
 * loads, when it can't be loaded, and where a system can't draw pictures in text. Same rules as Vencord: yourself is never shown; muted
 * channels, the open channel, blocked and ignored users are optional.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { redrawChannelNames } from "@utils/misc";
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
        description: "Choose avatars, dots or both. The dots are stationary.",
        options: [
            { label: "Avatars and dots", value: IndicatorMode.Dots | IndicatorMode.Avatars, default: true },
            { label: "Dots", value: IndicatorMode.Dots },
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

// Inline images share 240 reusable slots across plugins. Keep at most 60 distinct pictures
// in the last minute, by last use. The same person can have a different picture in each server.
const MAX_AVATARS = 60;
const seen = new Map<string, number>();

// 32 px as TypingTweaks has it, so the two share a picture. Fitted into the line.
// "" until the picture can be drawn: until then its place would stay empty.
function avatar(id: string, guildId: string) {
    const N = (globalThis as any).__native, url = UserStore.getUser(id)?.getAvatarURL?.(guildId, 32);
    if (!url || !N?.imageMarker) return "";
    const now = N.now();
    const oldest = seen.size >= MAX_AVATARS && !seen.has(url) ? seen.keys().next().value : undefined;
    if (oldest !== undefined && now - seen.get(oldest)! < 60_000) return "";
    const marker = N.imageMarker(url, 32, 32, 16, true);   // starts loading it
    if (!marker) return "";
    if (oldest !== undefined) {
        seen.delete(oldest);
        looks.delete(oldest);
    }
    seen.delete(url);
    seen.set(url, now);
    if (N.imageReady?.(url, 32, 32, 16)) {
        looks.delete(url);
        return marker;
    }
    lookAgain(url);
    return "";
}

// Phoenix asks for a name again when it draws, and at most every 250 ms, so a picture that comes sooner would wait for
// the next change in the list. After 6 seconds it isn't coming.
const looks = new Map<string, number>();
let timer: any;
function lookAgain(url: string) {
    const n = looks.get(url) ?? 0;
    // A changed avatar can introduce another URL. Keep the retry list
    // bounded without evicting a failed URL and starting its timer again.
    if (n >= 20 || (!n && looks.size >= MAX_AVATARS)) return;
    timer ??= setTimeout(() => { timer = undefined; redrawChannelNames(); }, 300);
    looks.set(url, n + 1);
}

function onTypingChange() { redrawChannelNames(); }

export default definePlugin({
    name: "TypingIndicator",
    description: "Show who is typing with avatars or dots beside supported channel names.",
    tags: ["Notifications", "Appearance", "Servers"],
    authors: [Devs.Nuckyz, Devs.fawn, Devs.Sqaaakoi],
    privacy: [],
    security: [],
    requires: ["text.channelRow"],
    settings,

    start() { TypingStore.addChangeListener(onTypingChange); },
    stop() {
        TypingStore.removeChangeListener(onTypingChange);
        clearTimeout(timer);
        timer = undefined;
        looks.clear();
        redrawChannelNames();
    },

    channelListName(channel: any, name: string) {
        const channelId = channel.id;
        const guildId = channel.guild_id ?? ChannelStore.getChannel(channelId)?.guild_id;
        if (!settings.store.includeMutedChannels && UserGuildSettingsStore.isChannelMuted(guildId, channelId)) return;
        // A thread can be open alongside the selected text or voice channel.
        if (!settings.store.includeCurrentChannel && SelectedChannelStore.getShownChannelIds().includes(channelId)) return;

        const myId = UserStore.getCurrentUser()?.id;
        const ids = Object.keys(TypingStore.getTypingUsers(channelId)).filter(id =>
            id !== myId
            && !(RelationshipStore.isBlocked(id) && !settings.store.includeBlockedUsers)
            && !(RelationshipStore.isIgnored(id) && !settings.store.includeIgnoredUsers)
        );
        if (!ids.length) return;

        const mode = settings.store.indicatorMode;
        const avatars = mode & IndicatorMode.Avatars ? ids.slice(0, 3).map(id => avatar(id, guildId)) : [""];
        return [name, " ", avatars.join(""), (mode & IndicatorMode.Dots || avatars.includes("")) && <TypingDots />];
    },
});
