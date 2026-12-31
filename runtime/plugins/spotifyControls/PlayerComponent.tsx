/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's player, drawn by Cinder's UI slots (no DOM): the album cover, song, artists and
// album (click opens them in Spotify), a seek bar made of clickable segments, and the five buttons.

import { openImageModal } from "@utils/discord";
import { copyWithToast } from "@utils/clipboard";
import { ContextMenuApi, Menu, useRef, useState } from "@webpack/common";
import { graphemePrefix } from "cinder/graphemes";
import { accountGeneration } from "cinder/stores";

import { settings } from ".";
import { SpotifyStore, type Track } from "./SpotifyStore";

const WHITE = "#f2f3f5";
const MUTED = "#b5bac1";
const GREEN = "#1ed760";
const SEGMENTS = 30;
const PANEL_SPACE = 76;   // the account panel card's height and margins
const PANEL_WIDTH = 358;  // the account panel card's width
const INNER = PANEL_WIDTH - 24;

// Phoenix's slots cannot ellipsize: long names are cut by length instead.
const clip = (s: string, max: number) => s.length > max ? graphemePrefix(s, max - 1).trimEnd() + "…" : s;

const formatDuration = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
    return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(sec).padStart(2, "0")}`;
};

function Svg(path: string, label: string) {
    return ({ color = WHITE }: { color?: string; }) => (
        <svg height="20" width="20" viewBox="0 0 24 24" color={color} aria-label={label}>
            <path d={path} fill={color} />
        </svg>
    );
}

// KraXen's icons (Material Icons, rounded)
const PlayButton = Svg("M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z", "play");
const PauseButton = Svg("M8 19c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2v10c0 1.1.9 2 2 2zm6-12v10c0 1.1.9 2 2 2s2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2z", "pause");
const SkipPrev = Svg("M7 6c.55 0 1 .45 1 1v10c0 .55-.45 1-1 1s-1-.45-1-1V7c0-.55.45-1 1-1zm3.66 6.82l5.77 4.07c.66.47 1.58-.01 1.58-.82V7.93c0-.81-.91-1.28-1.58-.82l-5.77 4.07c-.57.4-.57 1.24 0 1.64z", "previous");
const SkipNext = Svg("M7.58 16.89l5.77-4.07c.56-.4.56-1.24 0-1.63L7.58 7.11C6.91 6.65 6 7.12 6 7.93v8.14c0 .81.91 1.28 1.58.82zM16 7v10c0 .55.45 1 1 1s1-.45 1-1V7c0-.55-.45-1-1-1s-1 .45-1 1z", "next");
const Repeat = Svg("M7 7h10v1.79c0 .45.54.67.85.35l2.79-2.79c.2-.2.2-.51 0-.71l-2.79-2.79c-.31-.31-.85-.09-.85.36V5H6c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1s1-.45 1-1V7zm10 10H7v-1.79c0-.45-.54-.67-.85-.35l-2.79 2.79c-.2.2-.2.51 0 .71l2.79 2.79c.31.31.85.09.85-.36V19h11c.55 0 1-.45 1-1v-4c0-.55-.45-1-1-1s-1 .45-1 1v3z", "repeat");
const Shuffle = Svg("M10.59 9.17L6.12 4.7c-.39-.39-1.02-.39-1.41 0-.39.39-.39 1.02 0 1.41l4.46 4.46 1.42-1.4zm4.76-4.32l1.19 1.19L4.7 17.88c-.39.39-.39 1.02 0 1.41.39.39 1.02.39 1.41 0L17.96 7.46l1.19 1.19c.31.31.85.09.85-.36V4.5c0-.28-.22-.5-.5-.5h-3.79c-.45 0-.67.54-.36.85zm-.52 8.56l-1.41 1.41 3.13 3.13-1.2 1.2c-.31.31-.09.85.36.85h3.79c.28 0 .5-.22.5-.5v-3.79c0-.45-.54-.67-.85-.35l-1.19 1.19-3.13-3.14z", "shuffle");

function Button({ onClick, children }: { onClick: () => void; children: any; }) {
    return <div style={{ padding: "4px 6px", borderRadius: 4 }} onClick={onClick}>{children}</div>;
}

function Controls() {
    const { isPlaying, shuffle, repeat } = SpotifyStore;
    const nextRepeat = repeat === "off" ? "context" : repeat === "context" ? "track" : "off";
    return (
        <div style={{ display: "flex", flexDirection: "row", gap: 6, paddingLeft: (INNER - 184) / 2 }}>
            <Button onClick={() => SpotifyStore.setShuffle(!shuffle)}><Shuffle color={shuffle ? GREEN : MUTED} /></Button>
            <Button onClick={() => {
                settings.store.previousButtonRestartsTrack && SpotifyStore.position > 3000 ? SpotifyStore.seek(0) : SpotifyStore.prev();
            }}><SkipPrev /></Button>
            <Button onClick={() => SpotifyStore.setPlaying(!isPlaying)}>{isPlaying ? <PauseButton /> : <PlayButton />}</Button>
            <Button onClick={() => SpotifyStore.next()}><SkipNext /></Button>
            <Button onClick={() => SpotifyStore.setRepeat(nextRepeat)}>
                <span style={{ color: repeat === "off" ? MUTED : GREEN }}>
                    <Repeat color={repeat === "off" ? MUTED : GREEN} />{repeat === "track" ? "1" : ""}
                </span>
            </Button>
        </div>
    );
}

function SeekBar() {
    const { duration } = SpotifyStore.track!;
    const position = Math.min(SpotifyStore.position, duration);
    const filled = duration ? Math.round(position / duration * SEGMENTS) : 0;
    const segments = [] as any[];
    for (let i = 0; i < SEGMENTS; i++) {
        const at = (i + 0.5) / SEGMENTS * duration;
        const named = (i + 1) % 5 === 0;
        segments.push(
            <div style={{ width: Math.floor((INNER - SEGMENTS + 1) / SEGMENTS), height: 4, background: i < filled ? WHITE : "#4e5058", borderRadius: 2 }}
                aria-hidden={!named} aria-label={named ? `Go to ${formatDuration(at)}` : undefined}
                onClick={() => SpotifyStore.seek(at)} />
        );
    }
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ display: "flex", flexDirection: "row", gap: 1, padding: "4px 0" }}>{segments}</div>
            <div style={{ display: "flex", flexDirection: "row", gap: INNER - 64 }}>
                <span style={{ color: MUTED, fontSize: 11 }}>{formatDuration(position)}</span>
                <span style={{ color: MUTED, fontSize: 11 }}>{formatDuration(duration)}</span>
            </div>
        </div>
    );
}

// Vencord's menus (right-click on a link or the cover).
function CopyContextMenu({ type, name, path }: { type: string; name: string; path: string; }) {
    return (
        <Menu.Menu navId="spotify-copy-menu" onClose={() => { }} aria-label={`Spotify ${type} Menu`}>
            <Menu.MenuItem id="vc-spotify-copy-name" label={`Copy ${type} Name`} freshNavAction action={() => copyWithToast(name)} />
            <Menu.MenuItem id="vc-spotify-copy-link" label={`Copy ${type} Link`} freshNavAction action={() => copyWithToast("https://open.spotify.com" + path)} />
            <Menu.MenuItem id="vc-spotify-open" label={`Open ${type} in Spotify`} freshNavAction action={() => SpotifyStore.openExternal(path)} />
        </Menu.Menu>
    );
}

function AlbumContextMenu({ track }: { track: any; }) {
    return (
        <Menu.Menu navId="spotify-album-menu" onClose={() => { }} aria-label="Spotify Album Menu">
            <Menu.MenuItem id="open-album" label="Open Album" freshNavAction action={() => SpotifyStore.openExternal(`/album/${track.album.id}`)} />
            <Menu.MenuItem id="view-cover" label="View Album Cover" freshNavAction action={() => openImageModal(track.album.image)} />
            <Menu.MenuControlItem
                id="spotify-volume"
                freshNavAction
                key="spotify-volume"
                label="Volume"
                control={(props: any, ref: any) => (
                    <Menu.MenuSliderControl
                        {...props}
                        ref={ref}
                        value={SpotifyStore.volume}
                        minValue={0}
                        maxValue={100}
                        onChange={(v: number) => SpotifyStore.setVolumeSoon(v)}
                    />
                )}
            />
        </Menu.Menu>
    );
}

// Vencord's makeLinkProps: a click opens it in Spotify, a right-click opens the copy menu.
function linkProps(type: "Song" | "Artist" | "Album", condition: unknown, name: string, path: string) {
    if (!condition) return {};
    return {
        role: "link",
        "aria-label": name,
        onClick: () => SpotifyStore.openExternal(path),
        onContextMenu: (e: any) => ContextMenuApi.openContextMenu(e, () => <CopyContextMenu type={type} name={name} path={path} />),
    };
}

function Info() {
    const track = SpotifyStore.track!;
    const artists = track.artists.filter(a => a.name);
    const parts = [] as any[];
    let room = 34;
    artists.forEach((a, i) => {
        if (room <= 0) return;
        const name = clip(a.name, room);
        room = a.name.length > room ? 0 : room - name.length - 2;
        parts.push(<span style={{ color: WHITE }} {...linkProps("Artist", a.id, a.name, `/artist/${a.id}`)}>{name}</span>);
        if (i !== artists.length - 1 && room > 0) parts.push(", ");
    });
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ color: WHITE, fontWeight: 600 }} {...linkProps("Song", track.id, track.name, `/track/${track.id}`)}>{clip(track.name, 30)}</span>
            {artists.length > 0 && <div style={{ display: "flex", flexDirection: "row", color: MUTED, fontSize: 13 }}>{"by "}{parts}</div>}
            {track.album.name && (
                <div style={{ display: "flex", flexDirection: "row", color: MUTED, fontSize: 13 }}>
                    {"on "}
                    <span style={{ color: WHITE }} {...linkProps("Album", track.album.id, track.album.name, `/album/${track.album.id}`)}>{clip(track.album.name, 34)}</span>
                </div>
            )}
        </div>
    );
}

export function Player() {
    const { track, device, isPlaying } = SpotifyStore;
    // Each player and each login gets its own five minutes of inactivity.
    const paused = useRef<{ login: number; since: number; } | null>(null);
    const login = accountGeneration();
    if (isPlaying) paused.current = null;
    else if (paused.current?.login !== login) paused.current = { login, since: Date.now() };
    if (!track || !device?.is_active || (paused.current && Date.now() - paused.current.since >= 5 * 60 * 1000)) return null;

    return <PlayerCard track={track} />;
}

// When the card disappears there is no mouse-leave event. Drop its hover state with it.
function PlayerCard({ track }: { track: Track; }) {
    const [hovered, setHovered] = useState(false);

    // Phoenix's account panel is a card floating at the bottom of the sidebar (out of the layout):
    // the player is a card of the same look just above it, over the end of the channel list.
    // hoverControls: the button row (32 px and its 6 px gap) only while the pointer is on the player.
    const controls = !settings.store.hoverControls || hovered;
    const height = (track.album.name ? 146 : 128) - (controls ? 0 : 38);
    return (
        <div onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} style={{
            display: "flex", flexDirection: "column", gap: 6, padding: "10px 12px", background: "#24273a", borderRadius: 8,
            zIndex: 1,   // painted over the channel list, which Phoenix draws after the account panel
            width: PANEL_WIDTH, height, marginTop: -(height + PANEL_SPACE), marginBottom: PANEL_SPACE, marginLeft: 8, marginRight: 8,
        }}>
            <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8 }}>
                {track.album.image?.url && <img src={track.album.image.url} alt="Album Image" style={{ width: 48, height: 48, borderRadius: 4 }} onClick={() => openImageModal(track.album.image)}
                    onContextMenu={(e: any) => ContextMenuApi.openContextMenu(e, () => <AlbumContextMenu track={track} />)} />}
                <Info />
            </div>
            <SeekBar />
            {controls && <Controls />}
        </div>
    );
}
