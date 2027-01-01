/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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
 * Cinder port of Vencord's VoiceChatDoubleClick (Devs.Ven, Devs.D3SOX).
 *
 * As there, a click on a voice or stage channel counts when it is the second within 500 ms, or when
 * you are in that channel already. Enter, Space and a screen reader's click join at once: they
 * can't double-click. Clicks come from Cinder's onChannelClick (ui/channel_click.cpp, Windows and Linux
 * so far). Vencord also keeps invites to voice channels from joining; that is not done here.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { SelectedChannelStore } from "@webpack/common";

const GUILD_VOICE = 2, GUILD_STAGE_VOICE = 13;

// The click that is still waiting for its second one. Any other click in the list ends the wait.
let waiting: { id: string; at: number; } | null = null;

export default definePlugin({
    name: "VoiceChatDoubleClick",
    description: "Join voice chats via double click instead of single click. On Cinder: only in the channel list, on Windows with Discord 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. On other builds, or when the client is busy, one click still joins.",
    tags: ["Voice"],
    authors: [Devs.Ven, Devs.D3SOX],
    privacy: [],
    security: [],

    onChannelClick(channel: { id: string; type: number; }, event: { detail: number; preventDefault(): void; }) {
        const first = waiting, now = Date.now();
        waiting = null;
        if (channel.type !== GUILD_VOICE && channel.type !== GUILD_STAGE_VOICE) return;
        if (event.detail === 0 || SelectedChannelStore.getVoiceChannelId() === channel.id) return;
        if (first?.id === channel.id && now >= first.at && now - first.at < 500) return;

        waiting = { id: channel.id, at: now };
        event.preventDefault();
    },

    stop() {
        waiting = null;
    },
});
