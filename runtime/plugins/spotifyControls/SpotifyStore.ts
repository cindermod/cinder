/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's SpotifyStore reads Discord's Spotify socket (SPOTIFY_PLAYER_STATE) and sends
// commands through Discord's Spotify API helper. Phoenix has neither for plugins, so this store
// asks Discord for the Spotify connection's access token (through Phoenix's own REST client) and
// polls Spotify's Web API for the player, as Discord's web client does. Same fields and methods.

import { Logger } from "@utils/Logger";
import { RestAPI } from "@webpack/common";

import { settings } from ".";

export interface Track {
    id: string;
    name: string;
    duration: number;
    isLocal?: boolean;
    album: { id: string; name: string; image: { height: number; width: number; url: string; }; };
    artists: { id: string; href: string; name: string; type: string; uri: string; }[];
}

export interface Device {
    id: string;
    is_active: boolean;
}

type Repeat = "off" | "track" | "context";

const API_BASE = "https://api.spotify.com/v1/me/player";
const POLL_MS = 2000;
// Nothing playing (no device, or paused): the player is asked this often instead, ~8,600 requests a
// day rather than ~43,000, and music started on another device still shows within 10 s. A command
// (play, next, ...) asks again right after it.
const IDLE_POLL_MS = 10_000;
// After a command Spotify may still answer with the state from before it for a moment: polled every
// 2 s for this long, even when an answer says nothing plays.
const AFTER_COMMAND_MS = 10_000;
const NO_CONNECTION_RETRY_MS = 5 * 60 * 1000;

const listeners = new Set<() => void>();
const logger = new Logger("SpotifyControls");

class CinderSpotifyStore {
    public mPosition = 0;
    public _start = 0;

    public track: Track | null = null;
    public device: Device | null = null;
    public isPlaying = false;
    public repeat: Repeat = "off";
    public shuffle = false;
    public volume = 0;

    public isSettingPosition = false;

    private accountId: string | null = null;
    private token: string | null = null;
    private timer: any = null;
    private ticker: any = null;
    private retryAt = 0;

    addChangeListener(fn: () => void) { listeners.add(fn); }
    removeChangeListener(fn: () => void) { listeners.delete(fn); }
    emitChange() {
        for (const fn of listeners) try { fn(); } catch { }
        (globalThis as any).__cinder.uiSchedule?.();
    }

    public openExternal(path: string) {
        const url = settings.store.useSpotifyUris
            ? "spotify:" + path.replaceAll("/", (_, idx) => idx === 0 ? "" : ":")
            : "https://open.spotify.com" + path;
        window.open(url);
    }

    public get position(): number {
        let pos = this.mPosition;
        if (this.isPlaying) pos += Date.now() - this._start;
        return pos;
    }

    public set position(p: number) {
        this.mPosition = p;
        this._start = Date.now();
    }

    prev() { return this._req("post", "/previous"); }
    next() { return this._req("post", "/next"); }

    setVolume(percent: number) {
        return this._req("put", "/volume", { volume_percent: Math.round(percent) }).then(() => {
            this.volume = percent;
            this.emitChange();
        });
    }

    setPlaying(playing: boolean) {
        this.isPlaying = playing;   // shown at once; the next poll corrects it
        this.position = this.mPosition;
        this.emitChange();
        return this._req("put", playing ? "/play" : "/pause");
    }

    setRepeat(state: Repeat) {
        return this._req("put", "/repeat", { state }).then(() => { this.repeat = state; this.emitChange(); });
    }

    setShuffle(state: boolean) {
        return this._req("put", "/shuffle", { state }).then(() => { this.shuffle = state; this.emitChange(); });
    }

    seek(ms: number) {
        if (this.isSettingPosition) return Promise.resolve();
        this.isSettingPosition = true;
        this.position = ms;
        this.emitChange();
        return this._req("put", "/seek", { position_ms: Math.round(ms) })
            .catch(e => logger.error("Failed to seek", e))
            .finally(() => { this.isSettingPosition = false; });
    }

    // ---- Cinder: the token and the player state

    start() {
        if (this.timer) return;
        this.timer = setInterval(() => this.poll(), POLL_MS);
        // the seek bar and the time move every second while playing
        this.ticker = setInterval(() => { if (this.isPlaying && this.track) this.emitChange(); }, 1000);
        this.poll(true);
    }

    stop() {
        clearInterval(this.timer);
        clearInterval(this.ticker);
        this.timer = null;
        this.idleUntil = 0;
        this.track = null;
        this.device = null;
        this.isPlaying = false;
        this.emitChange();
    }

    private async getToken(force = false) {
        if (this.token && !force) return this.token;
        if (Date.now() < this.retryAt) return null;
        try {
            const { body: connections } = await RestAPI.get({ url: "/users/@me/connections" });
            const spotify = (connections ?? []).find((c: any) => c.type === "spotify" && !c.revoked);
            if (!spotify) { this.retryAt = Date.now() + NO_CONNECTION_RETRY_MS; return null; }
            this.accountId = spotify.id;
            const { body } = await RestAPI.get({ url: `/users/@me/connections/spotify/${spotify.id}/access-token` });
            this.token = body?.access_token ?? null;
        } catch (e) {
            logger.error("No Spotify access token", e);
            this.retryAt = Date.now() + 30_000;
            this.token = null;
        }
        return this.token;
    }

    private async spotify(method: string, url: string, retry = true): Promise<Response | null> {
        const token = await this.getToken();
        if (!token) return null;
        const res = await fetch(url, { method: method.toUpperCase(), headers: { Authorization: `Bearer ${token}` } });
        if (res.status === 401 && retry) {
            await this.getToken(true);
            return this.spotify(method, url, false);
        }
        return res;
    }

    private polling = false;
    private pausedUntil = 0;
    private idleUntil = 0;   // nothing playing: the interval skips polls until then
    private commands = 0;    // commands sent: a poll started before one answers from before it
    private commandAt = 0;   // when the last one was sent
    // soon: right after a command (or start), not held back while idle.
    async poll(soon = false) {
        if (!this.timer || this.polling || Date.now() < this.pausedUntil) return;   // stopped, or waiting
        if (!soon && Date.now() < this.idleUntil) return;
        this.polling = true;
        const commands = this.commands;
        // An answer that comes after stop(), or after a change made meanwhile, is dropped: the
        // first would bring the player back, the second undo what was just shown.
        const stale = () => !this.timer || commands !== this.commands;
        try {
            const res = await this.spotify("get", API_BASE);
            if (!res || stale()) return;
            if (res.status === 429) {   // rate limited: keep what is shown, wait as asked
                const after = Number(res.headers.get("retry-after")) || 10;
                this.pausedUntil = Date.now() + after * 1000;
                return;
            }
            if (!res.ok) return;   // a failed poll keeps the last state
            const idle = () => Date.now() - this.commandAt < AFTER_COMMAND_MS ? 0 : Date.now() + IDLE_POLL_MS;
            if (res.status === 204) {
                this.idleUntil = idle();
                if (this.track || this.device) { this.track = null; this.device = null; this.isPlaying = false; this.emitChange(); }
                return;
            }
            const s = await res.json();
            if (stale()) return;
            this.idleUntil = s.is_playing ? 0 : idle();
            const item = s.item;
            const track: Track | null = item && item.type === "track" ? {
                id: item.id,
                name: item.name,
                duration: item.duration_ms,
                isLocal: item.is_local,
                album: {
                    id: item.album?.id,
                    name: item.album?.name,
                    image: item.album?.images?.[0],
                },
                artists: item.artists ?? [],
            } : null;
            const changed = track?.id !== this.track?.id || s.is_playing !== this.isPlaying || s.device?.id !== this.device?.id
                || s.shuffle_state !== this.shuffle || s.repeat_state !== this.repeat
                || Math.abs((s.progress_ms ?? 0) - this.position) > 2500;
            this.track = track;
            this.device = s.device ?? null;
            this.isPlaying = !!s.is_playing;
            this.volume = s.device?.volume_percent ?? 0;
            this.repeat = s.repeat_state || "off";
            this.shuffle = !!s.shuffle_state;
            if (!this.isSettingPosition) this.position = s.progress_ms ?? 0;
            if (changed) this.emitChange();
        } catch (e) {
            logger.error("Player state failed", e);
        } finally {
            this.polling = false;
        }
    }

    _req(method: "post" | "get" | "put", route: string, query: Record<string, any> = {}) {
        this.commands++;
        this.commandAt = Date.now();
        this.idleUntil = 0;
        if (this.device?.is_active) query.device_id = this.device.id;
        const qs = Object.entries(query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
        return this.spotify(method, API_BASE + route + (qs ? "?" + qs : "")).then(res => {
            setTimeout(() => this.poll(true), 400);
            if (res && !res.ok && res.status !== 202) throw new Error(`Spotify ${route}: ${res.status}`);
            return res;
        });
    }
}

export const SpotifyStore = new CinderSpotifyStore();
