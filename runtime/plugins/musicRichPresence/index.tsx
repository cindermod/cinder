/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Sofia Lima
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

/*
 * Cinder port of Vencord's MusicRichPresence (Devs.Rini, Devs.Ven, Devs.angelcube, Devs.RuiNtD,
 * Devs.blahajZip, Devs.archeruwu).
 *
 * Vencord hands the activity to Discord with LOCAL_ACTIVITY_UPDATE, and Discord sends it. Phoenix has
 * no such event, so, like CustomRPC, the activity is added to the presence Phoenix sends itself.
 * Cinder sends none of its own: a new song, or silence, shows at your next presence update.
 *
 * As with Vencord, others see nothing of it while you are invisible, have "Share your detected
 * activities" off, or hide it with IgnoreActivities or GameActivityToggle.
 *
 * Not ported: reading the Last.fm page without an API key (see lastfm.ts).
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings, migratePluginSetting, migratePluginSettings } from "@api/Settings";
import { LinkButton } from "@components/Button";
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ActivityFlags, ActivityStatusDisplayType, ActivityType } from "@vencord/discord-types/enums";
import { RestAPI, UserStore } from "@webpack/common";
import { assetResolver, showCurrentGameOf } from "cinder/activities";

import { LastFMScrobbler } from "./lastfm";
import { invalidateListenBrainzCache, ListenBrainzScrobbler } from "./listenbrainz";

const logger = new Logger("MusicRichPresence");

export interface TrackData {
    name: string;
    album: string;
    artist: string;
    trackURL?: string;
    artistURL?: string;
    albumURL?: string;
    imageURL?: string;
    serviceName?: string;
}

export interface ScrobblerBackend {
    name: string,
    id: string,

    // wanted: false once the answer is of no use any more. Then no further request goes out.
    fetchTrackData(wanted: () => boolean): Promise<TrackData | null>;
    getUserURL(username: string): string;
}

const enum NameFormat {
    StatusName = "status-name",
    ArtistFirst = "artist-first",
    SongFirst = "song-first",
    ArtistOnly = "artist",
    SongOnly = "song",
    AlbumName = "album",
    ServiceName = "service-name"
}

const DISCORD_APP_ID = "1108588077900898414"; // private-check: ok, Vencord's public application
const LASTFM_PLACEHOLDER_IMAGE_HASH = "2a96cbd8b46e442fc41c2b86b821562f";
const POLL_MS = 16000;

export const settings = definePluginSettings({
    about: {
        type: OptionType.COMPONENT,
        description: "",
        component: About
    },
    scrobblerBackend: {
        description: "The scrobbler backend to use.",
        type: OptionType.SELECT,
        options: [
            {
                "label": "Last.FM",
                "value": "lastfm",
                "default": true
            },
            {
                "label": "ListenBrainz",
                "value": "listenbrainz"
            },
            {
                "label": "ListenBrainz Compatible (self-hosted)",
                "value": "listenbrainz-compatible"
            }
        ] as const
    },
    instanceBaseURL: {
        description: "The base url of your ListenBrainz instance.",
        type: OptionType.STRING,
        placeholder: "https://example.org",
        onChange: invalidateListenBrainzCache
    },
    instanceAPIBaseUrl: {
        description: "The base url of your ListenBrainz API.",
        type: OptionType.STRING,
        placeholder: "https://api.example.org",
        onChange: invalidateListenBrainzCache
    },
    apiKey: {
        displayName: "API Key",
        description: "Your own Last.fm API key. Without one nothing is shown from Last.fm",
        type: OptionType.STRING,
    },
    username: {
        description: "Username",
        type: OptionType.STRING,
    },
    shareUsername: {
        description: "Show link to scrobbler profile",
        type: OptionType.BOOLEAN,
        default: false,
    },
    clickableLinks: {
        description: "Make track, artist and album names clickable links",
        type: OptionType.BOOLEAN,
        default: true,
    },
    hideWithSpotify: {
        description: "Hide presence if Discord shows other music, like Spotify",
        type: OptionType.BOOLEAN,
        default: true,
    },
    hideWithActivity: {
        description: "Hide presence if you have any other presence",
        type: OptionType.BOOLEAN,
        default: false,
    },
    statusName: {
        description: "Custom status text. You can use the following variables: {artist} | {album} | {title}",
        type: OptionType.STRING,
        default: "some music",
    },
    statusDisplayType: {
        description: "Show the track / artist name in the member list",
        type: OptionType.SELECT,
        options: [
            {
                label: "Don't show (shows generic listening message)",
                value: "off"
            },
            {
                label: "Show artist name",
                value: "artist",
                default: true
            },
            {
                label: "Show track name",
                value: "track"
            }
        ]
    },
    nameFormat: {
        description: "Show name of song and artist in status name",
        type: OptionType.SELECT,
        options: [
            {
                label: "Use custom status name",
                value: NameFormat.StatusName,
                default: true
            },
            {
                label: "Use music service name (falls back to custom status text)",
                value: NameFormat.ServiceName
            },
            {
                label: "Use format 'artist - song'",
                value: NameFormat.ArtistFirst
            },
            {
                label: "Use format 'song - artist'",
                value: NameFormat.SongFirst
            },
            {
                label: "Use artist name only",
                value: NameFormat.ArtistOnly
            },
            {
                label: "Use song name only",
                value: NameFormat.SongOnly
            },
            {
                label: "Use album name (falls back to custom status text if song has no album)",
                value: NameFormat.AlbumName
            }
        ],
    },
    useListeningStatus: {
        description: 'Show "Listening to" status instead of "Playing"',
        type: OptionType.BOOLEAN,
        default: false,
    },
    missingArt: {
        description: "When album or album art is missing",
        type: OptionType.SELECT,
        options: [
            {
                label: "Use large scrobbler logo",
                value: "logo",
                default: true
            },
            {
                label: "Use generic placeholder",
                value: "placeholder"
            }
        ],
    },
    showLogo: {
        displayName: "Show Scrobbler Logo",
        description: "Show the scrobbler service logo by the album cover",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showAlbumCover: {
        description: "Show album cover. Disabling this will display a placeholder. Useful if your music has inappropriate art",
        type: OptionType.BOOLEAN,
        default: true,
    }
}, {
    apiKey: { hidden() { return this.store.scrobblerBackend !== "lastfm"; } },
    instanceBaseURL: { hidden() { return this.store.scrobblerBackend !== "listenbrainz-compatible"; } },
    instanceAPIBaseUrl: { hidden() { return this.store.scrobblerBackend !== "listenbrainz-compatible"; } },
});

const hasInvalidCustomInstance = () => settings.store.scrobblerBackend === "listenbrainz-compatible" && (!settings.store.instanceAPIBaseUrl || !settings.store.instanceBaseURL);

// Vencord's settingsAboutComponent.
function About() {
    const { scrobblerBackend, apiKey, username } = settings.use(["scrobblerBackend", "apiKey", "username", "instanceBaseURL", "instanceAPIBaseUrl"]);

    return [
        <Card>
            <Paragraph>Discord only sends your status when something about it changes, and Cinder adds the song then. So a new song can take a while to show, and the last one can stay after you stop, change something here or turn this off. Changing your status shows it at once.</Paragraph>
        </Card>,
        !username && (
            <Card variant="warning">
                <Paragraph>Enter your username below. Nothing is shown without it.</Paragraph>
            </Card>
        ),
        scrobblerBackend === "lastfm" && !apiKey && (
            <Card variant="warning">
                <Heading tag="h4">Last.fm needs an API key</Heading>
                <Paragraph>Set Application name and Application description to anything and leave the rest blank. Last.fm may ask for a Pro subscription. ListenBrainz needs no key.</Paragraph>
                <LinkButton size="small" href="https://www.last.fm/api/account/create">Create API Key</LinkButton>
            </Card>
        ),
        hasInvalidCustomInstance() && (
            <Card variant="danger">
                <Heading tag="h4">Invalid ListenBrainz compatible instance</Heading>
                <Paragraph>Provide both the API Base URL and the Instance Base URL for your custom ListenBrainz instance or switch back to ListenBrainz/Last.FM</Paragraph>
            </Card>
        ),
    ].filter(Boolean);
}

// ---- The song's activity ---------------------------------------------------------------------------
const MAX_LINKS = 200;
const links = new Map<string, string>();   // cover links Discord has resolved, this session
const { resolve } = assetResolver({
    get: (key: string) => links.get(key),
    set(key: string, path: string) {
        if (links.size >= MAX_LINKS) links.delete(links.keys().next().value!);
        links.set(key, path);
    },
});
// A picture Discord can't use is left out: the song still shows.
const getApplicationAsset = (key: string): Promise<string | undefined> =>
    resolve(DISCORD_APP_ID, key).then((id: string | null) => id ?? undefined, () => undefined);

function getLargeImage(track: TrackData): string | undefined {
    if (settings.store.showAlbumCover && track.imageURL && !track.imageURL.includes(LASTFM_PLACEHOLDER_IMAGE_HASH))
        return track.imageURL;

    if (settings.store.missingArt === "placeholder")
        return "placeholder";
}

function getStatusName(track: TrackData) {
    const custom = () => settings.store.statusName
        .replaceAll("{artist}", track.artist || "")
        .replaceAll("{album}", track.album || "")
        .replaceAll("{title}", track.name || "");
    switch (settings.store.nameFormat) {
        case NameFormat.ArtistFirst: return `${track.artist} - ${track.name}`;
        case NameFormat.SongFirst: return `${track.name} - ${track.artist}`;
        case NameFormat.ArtistOnly: return track.artist;
        case NameFormat.SongOnly: return track.name;
        case NameFormat.AlbumName: return track.album || custom();
        case NameFormat.ServiceName: return track.serviceName || custom();
        default: return custom();
    }
}

export async function createActivity(scrobbler: ScrobblerBackend, track: TrackData) {
    const { shareUsername, showLogo, clickableLinks, statusDisplayType, useListeningStatus, username } = settings.store;
    const largeImage = getLargeImage(track);
    const cover = largeImage && await getApplicationAsset(largeImage);

    const assets: any = { large_text: track.album || undefined };
    if (cover) {
        assets.large_image = cover;
        if (showLogo) {
            assets.small_image = await getApplicationAsset(`${scrobbler.id}-small`);
            assets.small_text = scrobbler.id;
        }
    } else {
        assets.large_image = await getApplicationAsset(`${scrobbler.id}-large`);
    }

    const activity: any = {
        application_id: DISCORD_APP_ID,
        // Discord takes no activity without a name.
        name: getStatusName(track).trim() || "some music",

        details: track.name,
        state: track.artist,
        status_display_type: {
            "off": ActivityStatusDisplayType.NAME,
            "artist": ActivityStatusDisplayType.STATE,
            "track": ActivityStatusDisplayType.DETAILS
        }[settings.store.statusDisplayType as string] ?? ActivityStatusDisplayType.STATE,

        assets,

        type: useListeningStatus ? ActivityType.LISTENING : ActivityType.PLAYING,
        flags: ActivityFlags.INSTANCE,
    };

    if (shareUsername) {
        activity.buttons = [`${scrobbler.name} Profile`];
        activity.metadata = { button_urls: [scrobbler.getUserURL(username!)] };
    }

    if (clickableLinks) {
        activity.details_url = track.trackURL;
        activity.state_url = track.artistURL;
        if (track.album) assets.large_url = track.albumURL;
    }

    return activity;
}

let current: any = null;       // what is added to the presence Phoenix sends
let currentSettings = "";      // the settings it was made with
let currentTrack = "";         // and the song
let round = 0;                 // an answer of an older round changes nothing
let failing = false;
let interval: ReturnType<typeof setInterval> | undefined;

// Compared rather than waited for with onChange: settings also change without it (an import, a sync).
const settingsNow = () => JSON.stringify(settings.plain);

function drop() {
    current = null;
    currentSettings = currentTrack = "";
}

function forget() {
    round++;
    drop();
}

export async function updatePresence() {
    // While nothing may be shown, nobody is asked for the song either.
    if (sharing !== true) {
        forget();
        if (sharing === null) fetchSharing();
        return;
    }
    if (!settings.store.username || hasInvalidCustomInstance()) return forget();

    const mine = ++round, made = settingsNow();
    const wanted = () => mine === round && made === settingsNow();
    const scrobbler = settings.store.scrobblerBackend === "lastfm" ? LastFMScrobbler : ListenBrainzScrobbler;
    try {
        const track = await scrobbler.fetchTrackData(wanted);
        if (!wanted()) return;
        if (!track) {
            drop();
        } else if (JSON.stringify(track) !== currentTrack || made !== currentSettings) {
            const activity = await createActivity(scrobbler, track);
            if (!wanted()) return;
            current = activity;
            currentTrack = JSON.stringify(track);
            currentSettings = made;
        }
        failing = false;
    } catch (e) {
        if (!wanted()) return;
        drop();
        if (!failing) logger.warn(`${scrobbler.name} didn't answer, no song is shown until it does`, e);
        failing = true;
    }
}

// ---- What others may see ---------------------------------------------------------------------------
// "Share your detected activities" (status.showCurrentGame) of the account that is logged in. Not known
// (null): nothing is added and Discord is asked.
let sharing: boolean | null = null;
let sharingChanges = 0;        // a fetch that an update or a login overtook is dropped
let fetchingAt = -1;           // sharingChanges of the fetch that is out
let loggedIn = false;

function setSharing(on: boolean | null) {
    const was = sharing;
    sharing = on;
    sharingChanges++;
    if (on !== true) forget();
    else if (was !== true) updatePresence();
}

function fetchSharing() {
    if (!loggedIn || fetchingAt === sharingChanges) return;
    const seen = fetchingAt = sharingChanges;
    RestAPI.get({ url: "/users/@me/settings-proto/1" }).then((r: any) => {
        if (seen !== sharingChanges) return;
        const on = showCurrentGameOf(r?.body?.settings);
        // All of the settings, and nothing about it: Discord's default. Unreadable: stays unknown.
        if (on !== null) setSharing(on ?? true);
    }, () => { }).finally(() => { if (fetchingAt === seen) fetchingAt = -1; });   // asked again with the next song check
}

function askAgain() {
    setSharing(null);
    fetchSharing();
}

// Another account may come next: what the last one shares says nothing about it.
function loggedOut() {
    loggedIn = false;
    setSharing(null);
}

// Vencord's activity goes through the filters of these two. Here they may have looked at the presence
// already when this plugin's turn comes, so they are asked about the song on its own.
function hiddenByPlugins(status: unknown) {
    return ["IgnoreActivities", "GameActivityToggle"].some(name => {
        if (!isPluginEnabled(name)) return false;
        const plugin = plugins[name] as any;
        const filter = plugin?.gatewaySend?.PRESENCE_UPDATE;
        if (!plugin?.started || typeof filter !== "function") return true;
        try {
            const answer = filter.call(plugin, { status, activities: [current] });
            return answer !== undefined && !answer?.activities?.length;
        } catch { return true; }
    });
}

function addTo(presence: any) {
    if (!current || !presence || presence.status === "invisible" || sharing !== true) return;
    if (currentSettings !== settingsNow()) return drop();   // made with settings that changed since
    const others: any[] = Array.isArray(presence.activities) ? presence.activities : [];
    if (settings.store.hideWithActivity && others.some(a => a?.type !== ActivityType.CUSTOM_STATUS)) return;
    if (settings.store.hideWithSpotify && others.some(a => a?.type === ActivityType.LISTENING)) return;
    if (hiddenByPlugins(presence.status)) return;
    return { ...presence, activities: [...others, current] };
}

migratePluginSettings("MusicRichPresence", "LastFMRichPresence");
migratePluginSetting("MusicRichPresence", "showLastFmLogo", "showLogo");
export default definePlugin({
    name: "MusicRichPresence",
    description: "Rich Presence for Last.FM/Listenbrainz. A new song shows when Discord next sends your status",
    tags: ["Activity", "Media"],
    searchTerms: ["lastfm", "LastFMRichPresence"],
    authors: [Devs.Rini, Devs.Ven, Devs.angelcube, Devs.RuiNtD, Devs.blahajZip, Devs.archeruwu],
    requires: ["gateway.send"],
    requiresRestart: false,

    settings,

    start() {
        failing = false;
        loggedIn = !!UserStore.getCurrentUser()?.id;
        updatePresence();
        interval = setInterval(updatePresence, POLL_MS);
    },

    stop() {
        clearInterval(interval);
        loggedOut();
    },

    flux: {
        READY(e: any) {
            loggedIn = true;
            setSharing(null);
            const on = typeof e?.userSettingsProto === "string" ? showCurrentGameOf(e.userSettingsProto) : null;
            // Nothing about it in the settings: Discord's default. READY often leaves them out: asked for.
            if (on === null) fetchSharing();
            else setSharing(on ?? true);
        },
        LOGOUT: loggedOut,
        USER_SETTINGS_PROTO_UPDATE(e: any) {
            const type = e?.settings?.type;
            if (type !== undefined && type !== 1) return;   // other settings
            const on = showCurrentGameOf(e?.settings?.proto);
            if (typeof on === "boolean") setSharing(on);
            // It can't be read, or it is all of the settings and leaves this out: only Discord knows then,
            // unless it was on and still is by default.
            else if (on === null || (e.partial !== true && sharing !== true)) askAgain();
        },
    },

    httpRequest: {
        "POST /auth/logout": () => loggedOut(),
    },

    gatewaySend: {
        // A login gets no song: which account it is, and what it shares, is only known with READY.
        IDENTIFY: () => loggedOut(),
        PRESENCE_UPDATE: (d: any) => addTo(d),
    },
});
