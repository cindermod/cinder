/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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
 * Cinder port of Vencord's RevealAllSpoilers (Devs.whqwert).
 *
 * There is no spoiler element to click for us, so Cinder tells Phoenix that a message's spoilers are
 * open (ui/spoilers.cpp, Windows and Linux so far) until you open another channel, as leaving the
 * channel closes them on web Discord. Ctrl+click works anywhere on a message with a spoiler, and
 * the message menu has it too. Spoilers in the text only: not images and files marked as one.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";
import { MessageStore } from "cinder/stores";

declare const __native: { revealSpoilers?(ids: string): boolean; };

const LIMIT = 1000;   // as many as ui/spoilers.cpp keeps
let revealed = new Set<string>();   // what Cinder has now
let channel: string | null = null;

/** Gives Cinder the whole list. False when it doesn't take it: then nothing changed, here neither. */
function apply(ids: Set<string>) {
    if (!__native.revealSpoilers?.(JSON.stringify([...ids]))) return false;
    revealed = ids;
    return true;
}

const SPOILER = /\|\|[^]+?\|\|/;
const hasSpoiler = (m: any): boolean => SPOILER.test(m?.content ?? "")
    || (m?.embeds ?? []).some((e: any) => SPOILER.test(e?.rawDescription ?? e?.description ?? "") || (e?.fields ?? []).some((f: any) => SPOILER.test(f?.rawValue ?? f?.value ?? "")))
    || (m?.message_snapshots ?? []).some((s: any) => hasSpoiler(s?.message));

function reveal(messages: any[]) {
    const ids = messages.filter(m => m?.id && !revealed.has(m.id) && hasSpoiler(m)).map(m => m.id);
    if (!ids.length) return;
    apply(new Set([...new Set([...revealed, ...ids])].slice(-LIMIT)));   // the oldest go first
}

const forget = () => { if (revealed.size) apply(new Set()); };

export default definePlugin({
    name: "RevealAllSpoilers",
    description: "Ctrl-click a message to reveal text spoilers. Ctrl+Shift-click includes cached messages in the channel. This does not reveal images or files. Available on Windows with Discord 2.0.101989 or 2.0.102170.",
    authors: [Devs.whqwert],
    privacy: [],
    security: [],
    requires: ["spoilers.reveal"],
    tags: ["Accessibility", "Chat", "Shortcuts", "Utility"],

    onMessageClick(message: any, { id }: { id: string; }, event: any) {
        if (!event.ctrlKey || event.cinderKeys?.backspace) return;
        // The store has only a channel's newest messages: the clicked one can be older than those.
        reveal(event.shiftKey ? [...MessageStore.getMessages(id).toArray(), message] : [message]);
    },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || revealed.has(message.id) || !hasSpoiler(message) || !apply(revealed)) return;
            children.push(<Menu.MenuItem id="vc-reveal-spoilers" label="Reveal Spoilers" icon="Eye" freshMessageAction action={() => reveal([message])} />);
        },
    },

    flux: {
        CHANNEL_SELECT({ channelId }: { channelId: string | null; }) {
            if (channelId === channel) return;
            channel = channelId;
            forget();
        },
    },

    stop: forget,
});
