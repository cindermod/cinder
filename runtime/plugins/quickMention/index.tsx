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

// Cinder: where the bar over a message takes no plugin buttons (@api/MessagePopover), the button is a message menu
// item. Shown where Vencord shows it: not in a server channel you can't send in.

import { messagePopoverWorks } from "@api/MessagePopover";
import { Devs } from "@utils/constants";
import { insertTextIntoChatInputBox } from "@utils/discord";
import definePlugin from "@utils/types";
import { accountCertain, channelsOnScreen, currentLogin } from "cinder/stores";
import { ChannelStore, Menu, PermissionStore } from "@webpack/common";

function Icon({ height = 24, width = 24, className = "icon" }: { height?: number | string; width?: number | string; className?: string; }) {
    return (
        <svg className={className} height={height} width={width} viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.486 2 2 6.486 2 12C2 17.515 6.486 22 12 22C14.039 22 15.993 21.398 17.652 20.259L16.521 18.611C15.195 19.519 13.633 20 12 20C7.589 20 4 16.411 4 12C4 7.589 7.589 4 12 4C16.411 4 20 7.589 20 12V12.782C20 14.17 19.402 15 18.4 15L18.398 15.018C18.338 15.005 18.273 15 18.209 15H18C17.437 15 16.6 14.182 16.6 13.631V12C16.6 9.464 14.537 7.4 12 7.4C9.463 7.4 7.4 9.463 7.4 12C7.4 14.537 9.463 16.6 12 16.6C13.234 16.6 14.35 16.106 15.177 15.313C15.826 16.269 16.93 17 18 17L18.002 16.981C18.064 16.994 18.129 17 18.195 17H18.4C20.552 17 22 15.306 22 12.782V12C22 6.486 17.514 2 12 2ZM12 14.599C10.566 14.599 9.4 13.433 9.4 11.999C9.4 10.565 10.566 9.399 12 9.399C13.434 9.399 14.6 10.565 14.6 11.999C14.6 13.433 13.434 14.599 12 14.599Z" />
        </svg>
    );
}

function canMention(message: any) {
    const channel = message?.author?.id && accountCertain() && ChannelStore.getChannel(message.channel_id);
    return !!channel && (!channel.guild_id || PermissionStore.canSendMessages(channel));
}

// Puts the author in the message box of the message's channel (a thread beside it has its own), if that is still open, and
// the login is the same.
function mention(message: any) {
    const login = currentLogin();
    return () => {
        if (login !== currentLogin() || !channelsOnScreen().includes(message.channel_id) || !canMention(message)) return;
        insertTextIntoChatInputBox(`<@${message.author.id}> `, message.channel_id);
    };
}

export default definePlugin({
    name: "QuickMention",
    description: "Adds a quick mention button to the message actions bar",
    authors: [Devs.kemo],
    uses: ["composer.text"],   // else it copies the mention
    privacy: [],
    security: [],

    contextMenus: {
        message(children, { message }) {
            if (messagePopoverWorks() || !canMention(message)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-quick-mention"
                    label="Quick Mention"
                    icon="At"
                    freshMessageAction
                    action={mention(message)}
                />
            );
        },
    },

    messagePopoverButton: {
        icon: Icon,
        render(message) {
            return canMention(message) ? { label: "Quick Mention", icon: Icon, onClick: mention(message) } : null;
        },
    },
});
