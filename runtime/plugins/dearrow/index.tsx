/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's Dearrow (Devs.Ven). Vencord looks up each YouTube embed on DeArrow when
 * it is drawn and swaps its title and thumbnail; a button on the embed switches between the two.
 * Phoenix draws embeds natively, so the lookup happens when a message with a YouTube embed arrives
 * (gateway or history), and Phoenix is handed the message again (a MESSAGE_UPDATE) with DeArrow's
 * title and thumbnail. Discord's later updates of a dearrowed message are changed the same way
 * before Phoenix sees them. The button is a message menu item ("Dearrow" / "Restore Original"),
 * shown when DeArrow has something for one of the message's embeds; "Hide button" hides it.
 */

import { addGatewayInterceptor } from "@api/Gateway";
import { updateMessage } from "@api/MessageUpdater";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { accountCertain, accountGeneration, currentLogin, MessageStore } from "cinder/stores";
import { Menu } from "@webpack/common";

const enum ReplaceElements {
    ReplaceAllElements,
    ReplaceTitlesOnly,
    ReplaceThumbnailsOnly
}

const settings = definePluginSettings({
    hideButton: {
        description: "Hide Dearrow and Restore Original in the message menu.",
        type: OptionType.BOOLEAN,
        default: false,
        restartNeeded: true
    },
    replaceElements: {
        description: "Choose which elements of the embed will be replaced",
        type: OptionType.SELECT,
        restartNeeded: true,
        options: [
            { label: "Everything (Titles & Thumbnails)", value: ReplaceElements.ReplaceAllElements, default: true },
            { label: "Titles", value: ReplaceElements.ReplaceTitlesOnly },
            { label: "Thumbnails", value: ReplaceElements.ReplaceThumbnailsOnly },
        ],
    },
    dearrowByDefault: {
        description: "Dearrow videos automatically",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: false
    }
});

const embedUrlRe = /https:\/\/www\.youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/;
const LIMIT = 1000;

type Branding = { title?: string; thumb?: string; } | null;

// video id -> what DeArrow has for it (null: nothing, or the lookup failed), or the lookup underway.
const brandings = new Map<string, Branding | Promise<Branding>>();
// message id -> its channel, whether it is dearrowed now, and its embeds as Discord sent them.
type State = { channelId: string; enabled: boolean; embeds: any[]; };
const dearrowed = new Map<string, State>();
const pending = new Map<string, { embeds: any[]; }>();
let owner = -1;

const remember = <K, V>(map: Map<K, V>, key: K, value: V) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > LIMIT) map.delete(map.keys().next().value as K);
};

const videoId = (embed: any): string | undefined =>
    embed?.provider?.name === "YouTube" && typeof embed.video?.url === "string" ? embedUrlRe.exec(embed.video.url)?.[1] : undefined;
const videoIds = (msg: any): string[] => (Array.isArray(msg?.embeds) ? msg.embeds : []).map(videoId).filter(Boolean) as string[];

// As Vencord's embedDidMount: the top title and thumbnail when they have no negative votes (a
// thumbnail that is the original one is no change).
async function lookup(id: string): Promise<Branding> {
    try {
        const res = await fetch(`https://sponsor.ajay.app/api/branding?videoID=${id}`);
        if (!res.ok) return null;
        const { titles, thumbnails } = await res.json();
        const { replaceElements } = settings.store;
        const hasTitle = titles?.[0]?.votes >= 0 && replaceElements !== ReplaceElements.ReplaceThumbnailsOnly;
        const hasThumb = thumbnails?.[0]?.votes >= 0 && !thumbnails[0].original && replaceElements !== ReplaceElements.ReplaceTitlesOnly;
        if (!hasTitle && !hasThumb) return null;
        return {
            ...(hasTitle ? { title: String(titles[0].title).replace(/(^|\s)>(\S)/g, "$1$2") } : {}),
            ...(hasThumb ? { thumb: `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=${id}&time=${thumbnails[0].timestamp}` } : {}),
        };
    } catch (err) {
        new Logger("Dearrow").error("Failed to dearrow embed", err);
        return null;
    }
}

function branding(id: string): Branding | Promise<Branding> {
    let b = brandings.get(id);
    if (b === undefined) {
        b = lookup(id).then(r => {
            if (brandings.get(id) === b) remember(brandings, id, r);
            return r;
        });
        remember(brandings, id, b);
    }
    return b;
}
const known = (id: string): Branding => { const b = brandings.get(id); return b instanceof Promise || b === undefined ? null : b; };

// `embeds` with DeArrow's titles and thumbnails (a copy).
function withBranding(embeds: any[]) {
    return embeds.map(e => {
        const b = known(videoId(e) ?? "");
        if (!b) return e;
        const out = { ...e };
        if (b.title) out.title = b.title;
        if (b.thumb) out.thumbnail = { ...e.thumbnail, url: b.thumb, proxy_url: b.thumb };
        return out;
    });
}
const copy = (x: any) => JSON.parse(JSON.stringify(x));

function currentAccount() {
    if (!started || !accountCertain()) return false;
    if (owner !== accountGeneration()) {
        owner = accountGeneration();
        dearrowed.clear();
        pending.clear();
        brandings.clear();
        hook();
    }
    return true;
}

function forget(id: string) {
    pending.delete(id);
    if (dearrowed.delete(id)) hook();
}

function sameVideos(msg: any, state: State) {
    return state.channelId === msg.channel_id && videoIds(msg).join(",") === videoIds(state).join(",");
}

// Discord may omit embeds on a text-only edit. Keep the toggle when all
// the same video links remain, including short links and links with a time.
function keepsVideos(content: string, tracked: { embeds: any[]; }) {
    const links = content.matchAll(/https?:\/\/(?:(?:www|m|music)\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|(?:shorts|embed|live)\/))([\w-]{11})(?![\w-])/gi);
    const remaining = new Set(Array.from(links, match => match[1]));
    return videoIds(tracked).every(id => remaining.has(id));
}

// Restore only while the original or its replacement is still present. The
// stores can see either one depending on when the history response was read.
function stillPresent(id: string, state: State) {
    const current = MessageStore.getMessage(state.channelId, id);
    if (!current || current.deleted || !Array.isArray(current.embeds)) return false;
    const shown = JSON.stringify(current.embeds);
    return shown === JSON.stringify(state.embeds) || shown === JSON.stringify(withBranding(state.embeds));
}

// Keep Discord's latest original when it updates the same videos. A different
// video needs its own lookup and will be handled by see().
function rewrite(msg: any) {
    const state = dearrowed.get(msg?.id);
    if (!state || !Array.isArray(msg.embeds) || !currentAccount() || dearrowed.get(msg.id) !== state || !sameVideos(msg, state)) return false;
    state.embeds = copy(msg.embeds);
    if (!state.enabled) return false;
    msg.embeds = withBranding(msg.embeds);
    return true;
}

function see(msg: any) {
    const id = msg?.id, channelId = msg?.channel_id;
    if (!id || !channelId || !currentAccount()) return;
    if (msg.embeds === undefined) {
        // A text edit can remove the link before a separate embed update arrives.
        const tracked = dearrowed.get(id) ?? pending.get(id);
        if (tracked && typeof msg.content === "string" && !keepsVideos(msg.content, tracked)) forget(id);
        return;
    }
    const previous = dearrowed.get(id);
    if (previous && sameVideos(msg, previous)) return;   // includes our own update
    forget(id);
    const ids = videoIds(msg);
    if (!ids.length) return;
    const login = currentLogin(), embeds = copy(msg.embeds);
    const request = { embeds };
    remember(pending, id, request);
    Promise.all(ids.map(branding)).then(found => {
        if (pending.get(id) !== request) return;
        pending.delete(id);
        if (!found.some(Boolean) || login !== currentLogin() || !currentAccount()) return;
        const state = { channelId, enabled: !!settings.store.dearrowByDefault, embeds };
        if (!stillPresent(id, state)) return;
        remember(dearrowed, id, state);
        hook();
        if (state.enabled) updateMessage(channelId, id, { embeds: withBranding(embeds) });
    });
}

function toggle(messageId: string, state: State) {
    if (!currentAccount() || dearrowed.get(messageId) !== state || !stillPresent(messageId, state)) return;
    state.enabled = !state.enabled;
    updateMessage(state.channelId, messageId, { embeds: state.enabled ? withBranding(state.embeds) : state.embeds });
}

// Discord's updates of a known message are only looked at once there is one: every handler on
// MESSAGE_UPDATE costs a parse of each update.
let started = false;
let unhook: (() => void) | null = null;
function hook() {
    const want = started && dearrowed.size > 0;
    if (want === !!unhook) return;
    if (want) unhook = addGatewayInterceptor("MESSAGE_UPDATE", d => rewrite(d) ? d : undefined);
    else { unhook!(); unhook = null; }
}

export default definePlugin({
    name: "Dearrow",
    description: "Makes YouTube embed titles and thumbnails less sensationalist, powered by Dearrow",
    tags: ["Media", "Utility"],
    authors: [Devs.Ven],
    privacy: [
        { text: "Sends the ID of YouTube videos in your chats to DeArrow, and loads titles and pictures from there.",
          contacts: ["sponsor.ajay.app", "dearrow-thumb.ajay.app"] },
    ],
    security: [],
    requires: ["gateway.rewrite"],
    settings,

    flux: {
        CONNECTION_OPEN() { currentAccount(); },
        MESSAGE_CREATE({ message }: any) { see(message); },
        MESSAGE_DELETE({ id }: any) { forget(id); },
        MESSAGE_DELETE_BULK({ ids }: any) { for (const id of ids ?? []) forget(id); },
        MESSAGE_UPDATE({ message }: any) { see(message); },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body: any) {
            if (!Array.isArray(body)) return;
            let any = false;
            for (const m of body) {
                if (rewrite(m)) any = true;
                else see(m);
            }
            return any ? body : undefined;
        },
    },

    contextMenus: {
        message(children, { message }) {
            const state = dearrowed.get(message?.id);
            if (!state || settings.store.hideButton || !currentAccount() || dearrowed.get(message.id) !== state || !stillPresent(message.id, state)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-dearrow-toggle"
                    label={state.enabled ? "Restore Original" : "Dearrow"}
                    icon="Image"
                    freshMessageAction
                    action={() => toggle(message.id, state)}
                />
            );
        },
    },

    start() {
        started = true;
        owner = accountGeneration();
    },

    // Vencord's patch goes with the plugin, so embeds show as sent: here Phoenix gets them back.
    stop() {
        started = false;
        pending.clear();
        if (accountCertain() && owner === accountGeneration()) {
            for (const [id, state] of dearrowed) if (state.enabled && stillPresent(id, state))
                updateMessage(state.channelId, id, { embeds: state.embeds });
        }
        brandings.clear();
        dearrowed.clear();
        hook();
    },
});
