/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's KeepCurrentChannel (Devs.Nuckyz). The channel you open is saved
 * (CHANNEL_SELECT, which Cinder dispatches when the chat pane's channel changes), and at start the
 * saved one is opened again through Phoenix's discord:// handler (NavigationRouter,
 * __native.navigate). Cinder starts plugins before READY, so the restore waits until the channel
 * is known (CONNECTION_OPEN), and channel changes before it (Phoenix reopening its own last
 * channel) are not saved over it. Its server comes from the channel itself where known.
 * Vencord's patch for account switching ("go home after switching") has no counterpart: Phoenix
 * switches accounts natively. "@favorites" is not restored (no such path for Phoenix's handler).
 */

import * as DataStore from "@api/DataStore";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelStore, NavigationRouter, SelectedChannelStore, SelectedGuildStore } from "@webpack/common";

export interface LogoutEvent {
    type: "LOGOUT";
    isSwitchingAccount: boolean;
}

interface ChannelSelectEvent {
    type: "CHANNEL_SELECT";
    channelId: string | null;
    guildId: string | null;
}

interface PreviousChannel {
    guildId: string | null;
    channelId: string | null;
}

const KEY = "KeepCurrentChannel_previousData";
let didStart = false;
let isSwitchingAccount = false;
let waiting = false;   // a saved channel to open once it is known
let previousCache: PreviousChannel | undefined;

// Only a channel is saved: Cinder starts plugins before it knows which channel is open.
function save(data: PreviousChannel) {
    if (!data.channelId) return;
    previousCache = data;
    DataStore.set(KEY, data);
}

function restore({ channelId, guildId }: PreviousChannel) {
    if (!channelId || !ChannelStore.hasChannel(channelId)) return;
    if (SelectedChannelStore.getChannelId() === channelId) return;   // already open
    const guild = ChannelStore.getChannel(channelId)?.guild_id ?? guildId;
    NavigationRouter.transitionToGuild(guild || "@me", channelId);
}

export default definePlugin({
    name: "KeepCurrentChannel",
    description: "Attempt to navigate to the channel you were in before switching accounts or loading Discord.",
    tags: ["Utility", "Organisation"],
    authors: [Devs.Nuckyz],
    privacy: [
        { text: "Keeps which channel you had open last on this computer." },
    ],
    security: [],

    flux: {
        LOGOUT(e: LogoutEvent) {
            ({ isSwitchingAccount } = e);
        },

        CONNECTION_OPEN() {
            if (waiting) {
                waiting = false;
                if (previousCache) restore(previousCache);
            }
            if (!isSwitchingAccount) return;
            isSwitchingAccount = false;

            if (previousCache)
                restore(previousCache);
        },

        async CHANNEL_SELECT({ guildId, channelId }: ChannelSelectEvent) {
            if (isSwitchingAccount || !didStart || waiting) return;

            save({
                guildId,
                channelId
            });
        }
    },

    async start() {
        previousCache = await DataStore.get<PreviousChannel>(KEY);
        if (!previousCache?.channelId) {
            // Nothing saved (or an empty save from before): keep the open channel, if one is.
            save({
                guildId: SelectedGuildStore.getGuildId() ?? null,
                channelId: SelectedChannelStore.getChannelId() ?? null
            });
        } else if (previousCache.channelId && ChannelStore.hasChannel(previousCache.channelId)) {
            restore(previousCache);
        } else if (previousCache.channelId) {
            waiting = true;
        }

        didStart = true;
    },

    stop() {
        didStart = false;
        waiting = false;
    }
});
