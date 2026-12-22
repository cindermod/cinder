/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ScrobblerBackend, settings, TrackData } from ".";

const TTL = 15 * 60 * 1000, MAX_KEPT = 200;

// Vencord's TTLMap: an answer is kept 15 minutes.
class Kept<T> {
    private map = new Map<string, { at: number; value: T; }>();
    has(key: string) {
        const hit = this.map.get(key);
        return !!hit && Date.now() - hit.at < TTL;
    }
    get(key: string) { return this.has(key) ? this.map.get(key)!.value : undefined; }
    set(key: string, value: T) {
        this.map.delete(key);
        if (this.map.size >= MAX_KEPT) this.map.delete(this.map.keys().next().value!);
        this.map.set(key, { at: Date.now(), value });
    }
    clear() { this.map.clear(); }
}

const coverArtCache = new Kept<string>();
const metadataCache = new Kept<Partial<TrackData>>();

const base = (url: string | undefined) => (url ?? "").trim().replace(/\/+$/, "");

interface Server { site: string; api: string; }
// Read once for each song check, so that one check never mixes two servers.
const currentServer = (): Server => settings.store.scrobblerBackend === "listenbrainz-compatible"
    ? { site: base(settings.store.instanceBaseURL), api: base(settings.store.instanceAPIBaseUrl) }
    : { site: "https://listenbrainz.org", api: "https://api.listenbrainz.org" };

export function invalidateListenBrainzCache() {
    coverArtCache.clear();
    metadataCache.clear();
}

const YoutubeVideoURLRegex = /^((?:https?:)?\/\/)?((?:www|m)\.)?((?:youtube(?:-nocookie)?\.com|youtu.be))(\/(?:[\w-]+\?v=|embed\/|live\/|v\/)?)([\w-]+)(\S+)?$/;

function fallbackToYoutubeThumbnail(originUrl: string | undefined): string | undefined {
    const match = originUrl?.match(YoutubeVideoURLRegex);
    return match ? `https://i.ytimg.com/vi/${match[5]}/maxresdefault.jpg` : undefined;
}

type Wanted = () => boolean;

// Every request asks first whether the song is still wanted: one check can be several requests.
async function getJson(wanted: Wanted, address: string, init?: any) {
    if (!wanted()) throw new Error("not wanted any more");
    const res = await fetch(address, init);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
}

async function fetchCoverArtArchive(wanted: Wanted, id: string, path: string) {
    if (coverArtCache.has(id)) return coverArtCache.get(id);
    const json = await getJson(wanted, `https://coverartarchive.org${path}`);
    const image: string = json.images[0].thumbnails.large;
    coverArtCache.set(id, image);
    return image;
}

async function fetchCoverArt(wanted: Wanted, releaseMBID?: string, releaseGroupMBID?: string, originUrl?: string): Promise<string | undefined> {
    return (
        (releaseMBID && await fetchCoverArtArchive(wanted, releaseMBID, `/release/${releaseMBID}`).catch(() => null)) ||
        (releaseGroupMBID && await fetchCoverArtArchive(wanted, releaseGroupMBID, `/release-group/${releaseGroupMBID}`).catch(() => null)) ||
        fallbackToYoutubeThumbnail(originUrl)
    );
}

async function tryLookup(wanted: Wanted, query: string): Promise<Record<string, any> | undefined> {
    const params = new URLSearchParams({ fmt: "json", limit: "1", query });
    // MusicBrainz asks every program to say what it is.
    const json = await getJson(wanted, `https://musicbrainz.org/ws/2/recording/?${params}`, {
        headers: { "User-Agent": "Cinder ( https://github.com/cindermod/cinder )" }
    });
    return json.recordings?.[0];
}

// A name inside a quoted Lucene phrase.
const quoted = (name: string) => `"${name.replace(/[\\"]/g, "\\$&")}"`;

async function getUrls(
    wanted: Wanted,
    server: Server,
    additionalInfo: Record<string, any> | undefined,
    trackName: string,
    artistName: string,
    releaseName: string | undefined
): Promise<Partial<TrackData>> {
    const url = (path: string) => server.site + path;
    // Kept answers hold links to the server, so each server has its own.
    const keyOf = (query: string) => JSON.stringify([server.site, server.api, query]);
    const keep = (query: string, data: Partial<TrackData>) => {
        // Requests that were not made any more left something out.
        if (wanted()) metadataCache.set(keyOf(query), data);
        return data;
    };

    // Well tagged music will have MBIDs which we can use directly. These are optional but highly recommended in ListenBrainz scrobbles.
    // If your music doesn't have these, it's highly recommended to use https://picard.musicbrainz.org/ to automatically add them
    if (additionalInfo?.recording_mbid) {
        const { release_group_mbid, release_mbid, recording_mbid, artist_mbids, origin_url } = additionalInfo;

        return {
            imageURL: await fetchCoverArt(wanted, release_mbid, release_group_mbid, origin_url),
            trackURL: url(`/track/${recording_mbid}`),
            albumURL: release_mbid
                ? url(`/release/${release_mbid}`)
                : release_group_mbid
                    ? url(`/release-group/${release_group_mbid}`)
                    : undefined,
            artistURL: artist_mbids?.length ? url(`/artist/${artist_mbids[0]}`) : undefined,
        };
    }

    // If no MBIDs are present, try searching MusicBrainz: first by ISRC (if present), then by name.
    const nameQuery = `artist:${quoted(artistName)} AND recording:${quoted(trackName)}${releaseName ? ` AND release:${quoted(releaseName)}` : ""}`;
    const queries = additionalInfo?.isrc ? [`isrc:${additionalInfo.isrc}`, nameQuery] : [nameQuery];

    for (const query of queries) {
        const kept = metadataCache.get(keyOf(query));
        if (kept) return kept;

        const metadata = await tryLookup(wanted, query);
        if (!metadata) continue;

        const artist = metadata["artist-credit"]?.[0]?.artist;
        const release = metadata.releases?.find((r: { title: string; }) => r.title === releaseName) || metadata.releases?.[0];
        const group = release?.["release-group"];

        const data: Partial<TrackData> = {
            imageURL: await fetchCoverArt(wanted, release?.id, group?.id, additionalInfo?.origin_url),
            trackURL: url(`/track/${metadata.id}/`),
            albumURL: release?.id
                ? url(`/release/${release.id}/`)
                : group?.id
                    ? url(`/release-group/${group.id}/`)
                    : undefined,
            artistURL: artist?.id ? url(`/artist/${artist.id}/`) : undefined,
            album: releaseName ?? release?.title ?? "Unknown",
        };
        return keep(query, data);
    }

    return keep(queries[queries.length - 1], { imageURL: fallbackToYoutubeThumbnail(additionalInfo?.origin_url) });
}

export const ListenBrainzScrobbler: ScrobblerBackend = {
    name: "ListenBrainz",
    id: "listenbrainz",

    async fetchTrackData(wanted) {
        const server = currentServer();
        const json = await getJson(wanted, `${server.api}/1/user/${encodeURIComponent(settings.store.username!)}/playing-now`);
        const data = json.payload?.listens?.[0];
        if (!data?.playing_now || !data?.track_metadata)
            return null;

        const { track_name, artist_name, release_name, additional_info } = data.track_metadata;
        const name = track_name || "Unknown", artist = artist_name || "Unknown";
        // Links and the cover are extras: the song shows without them too.
        const urls = await getUrls(wanted, server, additional_info, name, artist, release_name || undefined).catch((): Partial<TrackData> => ({}));

        return {
            name,
            artist,
            album: release_name || "Unknown",
            serviceName: additional_info?.music_service_name || additional_info?.submission_client,
            ...urls
        };
    },

    getUserURL: username => `${currentServer().site}/user/${encodeURIComponent(username)}`,
};
