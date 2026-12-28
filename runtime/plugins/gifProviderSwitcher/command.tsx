/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord puts Discord's old /tenor command back ("Add back tenor command"): Discord shows what the
// provider finds above the message box and sends the one you pick. Phoenix's command picker takes no
// commands of plugins, so here "/tenor cat" opens a window with the results, as still pictures (the
// first frame of each GIF); a click sends that GIF to the channel the command was typed in. Nothing
// is asked of the provider before the command is sent, and nothing is sent without a click.

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption } from "@api/Commands";
import { Grid } from "@components/Grid";
import { sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { closeModal, hasModalOpen, openModal } from "@utils/modal";
import { Modal, showToast, Toasts, useRef, UserStore, useState } from "@webpack/common";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, onLoginLost } from "cinder/stores";

import type { DiscordGif } from ".";

const logger = new Logger("GifProviderSwitcher");
const RESULTS = 12, COLUMNS = 3;
const TILE_W = 170, TILE_H = 120;

// Retire both the pending search and the clickable results, even if a
// second account has already disconnected by the time the reply arrives.
let session = {};
const windows = new Set<string>();

export function resultSession() {
    return session;
}

export function dismissResults() {
    session = {};
    for (const key of [...windows]) closeModal(key);
    windows.clear();
}

export function watchLogin() {
    const lost = onLoginLost(dismissResults);
    const changed = onAccountsChange(() => { if (!accountCertain()) dismissResults(); });
    return () => { lost(); changed(); dismissResults(); };
}

interface Provider {
    search(q: string, limit: number, mediaFormat: string, locale: string): Promise<DiscordGif[]>;
    registerShare(id: string, q: string, locale: string): Promise<unknown>;
}

// The picture's size inside a tile, its shape kept.
export function fit(width: number, height: number) {
    if (!(width > 0 && height > 0)) return { width: TILE_W, height: TILE_H };
    const k = Math.min(TILE_W / width, TILE_H / height);
    return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

// The window can open after you went on to another channel, so it says where the GIF goes.
function placeOf(channel: any) {
    if (channel?.name) return channel.guild_id ? `#${channel.name}` : channel.name;
    const id = channel?.type === 1 && (channel.recipient_ids?.[0] ?? channel.recipients?.[0]?.id ?? channel.recipients?.[0]);
    const user = id && UserStore.getUser(String(id));
    if (user) return user.globalName ?? user.global_name ?? user.username;
    return channel?.type === 3 ? "the group" : "the channel you typed it in";
}

function Results({ gifs, query, name, place, pick, ...modalProps }: any) {
    const [sending, setSending] = useState(false);
    const busy = useRef(false);   // from the first click on, `sending` only from the next drawing
    const click = async (gif: DiscordGif) => {
        if (busy.current) return;
        busy.current = true;
        setSending(true);
        if (await pick(gif)) modalProps.onClose();
        else { busy.current = false; setSending(false); }
    };
    return (
        <Modal {...modalProps} size="md" title={`${name}: ${query}`} subtitle={sending ? "Sending..." : `Click a GIF to send it to ${place}`}>
            <Grid columns={COLUMNS} gap={8}>
                {gifs.map((gif: DiscordGif) => (
                    <div
                        key={gif.id}
                        onClick={() => click(gif)}
                        style={{ display: "flex", flexDirection: "row", width: TILE_W, height: TILE_H, justifyContent: "center", alignItems: "center", background: "var(--background-tertiary, #1e1f22)", borderRadius: 4 }}
                    >
                        <img src={gif.src} alt={gif.title} {...fit(gif.width, gif.height)} style={{ borderRadius: 4 }} />
                    </div>
                ))}
            </Grid>
        </Modal>
    );
}

export const tenorCommand = (source: () => { provider: Provider; name: string; locale: string; }) => ({
    name: "tenor",
    description: "Search for a GIF and send it",
    inputType: ApplicationCommandInputType.BUILT_IN,
    options: [{
        name: "query",
        description: "What to search for",
        type: ApplicationCommandOptionType.STRING,
        required: true
    }],
    async execute(args: any[], ctx: any) {
        if (!accountCertain()) return;
        const login = currentLogin(), opened = session;
        const query = String(findOption(args, "query", "")).trim();
        const { provider, name, locale } = source();
        const current = () => opened === session && login === currentLogin() && accountCertain() && source().provider === provider;
        let gifs: DiscordGif[];
        try {
            gifs = await provider.search(query, RESULTS, "gif", locale);
        } catch (e) {
            if (!current()) return;
            logger.warn("the search of a /tenor command failed", e);
            return showToast(`${name} did not answer`, Toasts.Type.FAILURE);
        }
        if (!current()) return;
        if (!gifs.length) return showToast(`${name} found no GIFs`, Toasts.Type.MESSAGE);

        let closed = false, key: string;
        const forget = () => { closed = true; windows.delete(key); };
        const pick = async (gif: DiscordGif) => {
            if (closed || !current()) return true;
            try {
                await sendMessage(ctx.channel.id, { content: gif.url });
            } catch {
                if (closed || !current()) return true;
                showToast("The GIF could not be sent", Toasts.Type.FAILURE);
                return false;
            }
            if (closed || !current()) return true;
            provider.registerShare(gif.id, query, locale).catch(() => { });
            return true;
        };
        key = openModal(props => current() ? <Results {...props} gifs={gifs} query={query} name={name} place={placeOf(ctx.channel)} pick={pick} /> : null,
            { onCloseCallback: forget, onDropped: forget });
        if (hasModalOpen(key)) windows.add(key);
        else showToast("Cinder can't open a window here yet", Toasts.Type.FAILURE);
    }
});
