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

// Cinder: Phoenix has no hover bar on messages for plugins, so Vencord's popover button is a
// message menu item. Shown where Vencord shows the button: not in a server channel you can't send in.

import { Devs } from "@utils/constants";
import { insertTextIntoChatInputBox } from "@utils/discord";
import definePlugin from "@utils/types";
import { accountCertain, currentLogin, shownChannelId } from "cinder/stores";
import { ChannelStore, Menu, PermissionsBits, PermissionStore } from "@webpack/common";

export default definePlugin({
    name: "QuickMention",
    description: "Choose Quick Mention in a message menu to add the author to your draft.",
    authors: [Devs.kemo],
    uses: ["composer.text"],   // else it copies the mention
    privacy: [],
    security: [],

    contextMenus: {
        message(children, { message }) {
            const id = message?.author?.id;
            if (!id || !accountCertain()) return;
            const login = currentLogin(), source = message.channel_id;
            const channel = ChannelStore.getChannel(message.channel_id);
            if (!channel) return;
            if (channel.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-quick-mention"
                    label="Quick Mention"
                    icon="At"
                    freshMessageAction
                    action={() => {
                        if (login !== currentLogin() || !accountCertain() || shownChannelId() !== source) return;
                        const chat = ChannelStore.getChannel(source);
                        if (!chat || (chat.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, chat))) return;
                        insertTextIntoChatInputBox(`<@${id}> `);
                    }}
                />
            );
        },
    },
});
