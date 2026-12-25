/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SpotifyShareCommands (Devs.katlyn).
 *
 * Same commands (/track, /album, /artist) and messages. The track comes from the Spotify activity
 * on your account (SpotifyStore, from the gateway's session list), so it needs a client that
 * publishes that activity while you listen. When it has no album and artist ids, /album and /artist
 * ask Spotify for them (loadTrack), and only then; /track needs no ids.
 */

import { ApplicationCommandInputType, findOption, OptionalMessageOption, sendBotMessage } from "@api/Commands";
import { Devs } from "@utils/constants";
import { sendMessage } from "@utils/discord";
import definePlugin from "@utils/types";
import { FluxDispatcher, MessageActions, PendingReplyStore, SpotifyStore } from "@webpack/common";

function makeCommand(name: string, formatUrl: (track: any) => string, needsIds = true) {
    return {
        name,
        description: `Share your current Spotify ${name} in chat`,
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [OptionalMessageOption],
        async execute(options: any[], { channel }: any) {
            const track = needsIds ? await SpotifyStore.loadTrack() : SpotifyStore.getTrack();
            if (track === undefined) return;   // another account signed in while Spotify was asked
            if (!track) {
                return sendBotMessage(channel.id, {
                    content: "You're not listening to any music."
                });
            }
            // local tracks have an id of null
            if (track.id == null) {
                return sendBotMessage(channel.id, {
                    content: "Failed to find the track on spotify."
                });
            }

            const data = formatUrl(track);
            // Cinder: the activity may lack album/artist ids (its metadata is optional).
            if (!data || data.includes("undefined")) {
                return sendBotMessage(channel.id, {
                    content: `Failed to find the ${name} on spotify.`
                });
            }
            const message = findOption(options, "message");

            // Note: Due to how Discord handles commands, we need to manually create and send the message
            // Cinder returns it: when the message can't be sent, the command says so (@api/Commands)
            return sendMessage(
                channel.id,
                { content: message ? `${message} ${data}` : data },
                false,
                MessageActions.getSendMessageOptionsForReply(PendingReplyStore.getPendingReply(channel.id))
            ).then(() => {
                FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId: channel.id });
            });
        }
    };
}

export default definePlugin({
    name: "SpotifyShareCommands",
    description: "Share your current Spotify track, album or artist via slash command (/track, /album, /artist)",
    tags: ["Media", "Commands"],
    authors: [Devs.katlyn],
    privacy: [
        { text: "Asks Spotify for the album or artist when you use /album or /artist.",
          contacts: ["api.spotify.com"] },
    ],
    security: [],
    requires: ["signin"],
    commands: [
        makeCommand("track", track => `https://open.spotify.com/track/${track.id}`, false),
        makeCommand("album", track => `https://open.spotify.com/album/${track.album.id}`),
        makeCommand("artist", track => track.artists[0]?.external_urls.spotify)
    ]
});
