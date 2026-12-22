/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// As Vencord's, but only through Last.fm's API with your own key: without one Vencord reads the
// profile page as a browser would, past Last.fm's protection against that. Not done here.
import { Logger } from "@utils/Logger";

import { ScrobblerBackend, settings, TrackData } from ".";

const enum LastFmError {
    // User has activity set to private
    LoginRequired = 17
}

let unusableUserApiKey: string | null = null;

const logger = new Logger("MusicRichPresence/LastFM");

const url = (path: string) => `https://www.last.fm${path}`;
const music = (...parts: string[]) => url(`/music/${parts.map(encodeURIComponent).join("/")}`);

async function getRecentTracks(apiKey: string, username: string) {
    const params = new URLSearchParams({
        method: "user.getrecenttracks",
        api_key: apiKey,
        user: username,
        limit: "1",
        format: "json"
    });

    return await fetch(`https://ws.audioscrobbler.com/2.0/?${params}`);
}

function toTrackData(json: any): TrackData | null {
    // One track comes as an object, more as an array (limit 1 still gives two while one plays).
    const tracks = json?.recenttracks?.track;
    const trackData = Array.isArray(tracks) ? tracks[0] : tracks;
    if (!trackData?.["@attr"]?.nowplaying)
        return null;

    const artist = trackData.artist?.["#text"], album = trackData.album?.["#text"];
    return {
        name: trackData.name || "Unknown",
        album: album || "",
        artist: artist || "Unknown",
        trackURL: trackData.url,
        artistURL: artist ? music(artist) : undefined,
        albumURL: artist && album ? music(artist, album) : undefined,
        imageURL: trackData.image?.find((x: any) => x.size === "large")?.["#text"]
    };
}

export const LastFMScrobbler: ScrobblerBackend = {
    name: "Last.FM",
    id: "lastfm",

    async fetchTrackData(wanted) {
        const { apiKey, username } = settings.store;
        if (!apiKey || apiKey === unusableUserApiKey) return null;

        const res = await getRecentTracks(apiKey, username!);
        const json = await res.json().catch(() => null);
        if (!wanted()) return null;
        if (res.status === 403 && json?.error !== LastFmError.LoginRequired) {
            unusableUserApiKey = apiKey;
            logger.warn("Last.fm refused the API key: not asked again until it is changed");
            return null;
        }
        if (!res.ok || json?.error) throw new Error(`Last.fm: HTTP ${res.status}, error ${Number(json?.error) || "none"}`);
        return toTrackData(json);
    },

    getUserURL: username => url(`/user/${encodeURIComponent(username)}`),
};
