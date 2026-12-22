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
 * before Phoenix sees them. On phones only the drawing changes (@api/MessageLooks). The button is a message menu item ("Dearrow" / "Restore Original"),
 * shown when DeArrow has something for one of the message's embeds; "Hide button" hides it.
 */

import { addGatewayInterceptor } from "@api/Gateway";
import { messageLooks } from "@api/MessageLooks";
import { updateMessage } from "@api/MessageUpdater";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

const enum ReplaceElements {
    ReplaceAllElements,
    ReplaceTitlesOnly,
    ReplaceThumbnailsOnly
}

const settings = definePluginSettings({
    hideButton: {
        description: "Hides the Dearrow button from YouTube embeds",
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
const dearrowed = new Map<string, { channelId: string; enabled: boolean; embeds: any[]; }>();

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
        b = lookup(id).then(r => (remember(brandings, id, r), r));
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

// On phones the message stays as Discord sent it, and is only drawn with the other titles and thumbnails.
const looks = messageLooks("Dearrow");
function show(messageId: string, { channelId, enabled, embeds }: { channelId: string; enabled: boolean; embeds: any[]; }) {
    if (!looks.here()) return updateMessage(channelId, messageId, { embeds: enabled ? withBranding(embeds) : embeds });
    looks.set(messageId, enabled ? { embeds: embeds.map((e, index) => ({ e, index, b: known(videoId(e) ?? "") })).filter(x => x.b)
        .map(({ e, index, b }) => ({ index, url: e.url, title: b!.title, thumbnail: b!.thumb })) } : null);
}

// Discord's copy of a message we know: kept as the original, and dearrowed in place if it is.
// True if it changed.
function rewrite(msg: any) {
    const state = dearrowed.get(msg?.id);
    if (!state || !Array.isArray(msg.embeds) || !videoIds(msg).length) return false;
    state.embeds = copy(msg.embeds);
    if (looks.here()) show(msg.id, state);
    if (!state.enabled || looks.here()) return false;
    msg.embeds = withBranding(msg.embeds);
    return true;
}

// A message as Discord sent it: look up its YouTube embeds, then hand Phoenix the dearrowed copy.
function see(msg: any, channelId = msg?.channel_id) {
    if (!msg?.id || !channelId || dearrowed.has(msg.id)) return;
    const ids = videoIds(msg);
    if (!ids.length) return;
    const embeds = copy(msg.embeds);
    Promise.all(ids.map(branding)).then(found => {
        if (!started || dearrowed.has(msg.id) || !found.some(Boolean)) return;
        const enabled = !!settings.store.dearrowByDefault;
        remember(dearrowed, msg.id, { channelId, enabled, embeds });
        hook();
        if (enabled) show(msg.id, { channelId, enabled, embeds });
    });
}

function toggle(messageId: string) {
    const state = dearrowed.get(messageId);
    if (!state) return;
    state.enabled = !state.enabled;
    show(messageId, state);
}

// Discord's updates of a known message are only looked at once there is one: every handler on
// MESSAGE_UPDATE costs a parse of each update.
let started = false;
let unhook: (() => void) | null = null;
function hook() {
    const want = started && dearrowed.size > 0 && !looks.here();
    if (want === !!unhook) return;
    if (want) unhook = addGatewayInterceptor("MESSAGE_UPDATE", d => rewrite(d) ? d : undefined);
    else { unhook!(); unhook = null; }
}

export default definePlugin({
    name: "Dearrow",
    description: "Makes YouTube embed titles and thumbnails less sensationalist, powered by Dearrow",
    tags: ["Media", "Utility"],
    authors: [Devs.Ven],
    readsMessages: true,
    requires: ["message.look"],
    settings,

    flux: {
        MESSAGE_CREATE({ message }: any) { see(message); },
        // On phones nothing looks at an update before Discord does, so a new copy of a known message comes here.
        MESSAGE_UPDATE({ message }: any) { if (looks.here()) rewrite(message); see(message); },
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
            if (!state || settings.store.hideButton) return;
            children.push(
                <Menu.MenuItem
                    id="vc-dearrow-toggle"
                    label={state.enabled ? "Restore Original" : "Dearrow"}
                    icon="Image"
                    action={() => toggle(message.id)}
                />
            );
        },
    },

    start() {
        started = true;
    },

    // Vencord's patch goes with the plugin, so embeds show as sent: here Phoenix gets them back.
    stop() {
        started = false;
        if (!looks.here()) for (const [id, { channelId, enabled, embeds }] of dearrowed) if (enabled) updateMessage(channelId, id, { embeds });
        dearrowed.clear();
        hook();
    },
});
