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
 * Cinder port of Vencord's GreetStickerPicker (Devs.Ven).
 * Vencord opens its picker on a right-click of the "Wave to say hi!" button under a join message.
 * Phoenix's button takes no plugin right-click, so the same menu is in the join message's own
 * context menu: "Greet Mode: ...", "Greet Stickers: <name>" and, with the private
 * unholyMultiGreetEnabled setting, "Unholy Multi-Greet: ...". Phoenix's menus have no submenus,
 * radio or check items: submenus are listed as "<submenu>: <item>", and the chosen mode and
 * the picked multi-greet stickers carry a check mark icon. Each click closes the menu.
 * The stickers are the six Phoenix's own Wave button picks from (its table matches the one
 * Vencord reads from Discord's code). A greet goes out as Discord's (POST /channels/:id/greet),
 * a "Message" or multi-greet as a normal reply with the stickers, both mentioning the new member.
 * Shown on join messages by someone else, where you can send messages (where Discord shows the
 * Wave button).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Menu, MessageActions, MessageStore, PermissionsBits, PermissionStore, showToast, Toasts, UserStore } from "@webpack/common";

enum GreetMode {
    Greet = "Greet",
    NormalMessage = "Message"
}

const logger = new Logger("GreetStickerPicker");

const settings = definePluginSettings({
    greetMode: {
        type: OptionType.SELECT,
        options: [
            { label: "Greet (you can only greet 3 times)", value: GreetMode.Greet, default: true },
            { label: "Normal Message (you can greet spam)", value: GreetMode.NormalMessage }
        ],
        description: "Choose the greet mode"
    }
}).withPrivateSettings<{
    multiGreetChoices?: string[];
    unholyMultiGreetEnabled?: boolean;
}>(["multiGreetChoices", "unholyMultiGreetEnabled"]);

// Discord's welcome stickers, as in Phoenix's table (id, format type, description).
export const WELCOME_STICKERS = [
    { id: "749054660769218631", format_type: 3, description: "Wumpus waves hello" },
    { id: "751606379340365864", format_type: 3, description: "Nelly peeks around a wall and waves hello" },
    { id: "754108890559283200", format_type: 3, description: "Clyde cheerfully waving" },
    { id: "781291131828699156", format_type: 2, description: "Choco waves in greeting" },
    { id: "816087792291282944", format_type: 3, description: "Doggo spins and greets you" },
    { id: "819128604311027752", format_type: 3, description: "Peach raising her arms in distress" },
];

const USER_JOIN = 7;
const CHECK = "CheckmarkSmall";

function greet(channel: any, message: any, stickers: string[]) {
    const options: any = MessageActions.getSendMessageOptionsForReply({
        channel,
        message,
        shouldMention: true,
        showMentionToggle: true
    });

    let sent: Promise<unknown>;
    if (settings.store.greetMode === GreetMode.NormalMessage || stickers.length > 1) {
        options.stickerIds = stickers;
        const msg = {
            content: "",
            tts: false,
            invalidEmojis: [],
            validNonShortcutEmojis: []
        };

        sent = MessageActions._sendMessage(channel.id, msg, options);
    } else {
        sent = MessageActions.sendGreetMessage(channel.id, stickers[0], options);
    }
    Promise.resolve(sent).catch(e => {
        logger.error("Failed to greet", e);
        showToast("Could not send the greet", Toasts.Type.FAILURE);
    });
}

// Vencord's GreetMenu. Ids stay short: Phoenix keeps at most 23 bytes of an item id.
function GreetMenu({ channel, message }: { message: any, channel: any; }) {
    const s = settings.use(["greetMode", "multiGreetChoices"]);
    const { greetMode, multiGreetChoices = [] } = s;

    return [
        <Menu.MenuItem id="gsp-mode" label="Greet Mode">
            {Object.values(GreetMode).map(mode => (
                <Menu.MenuRadioItem
                    key={mode}
                    group="greet-mode"
                    id={"gsp-mode-" + mode}
                    label={mode}
                    checked={mode === greetMode}
                    icon={mode === greetMode ? CHECK : undefined}
                    action={() => s.greetMode = mode}
                />
            ))}
        </Menu.MenuItem>,

        <Menu.MenuItem id="gsp-stickers" label="Greet Stickers">
            {WELCOME_STICKERS.map(sticker => (
                <Menu.MenuItem
                    key={sticker.id}
                    id={"gsp-" + sticker.id}
                    label={sticker.description.split(" ")[0]}
                    freshMessageAction
                    action={() => greet(channel, message, [sticker.id])}
                />
            ))}
        </Menu.MenuItem>,

        !settings.store.unholyMultiGreetEnabled ? null : (
            <Menu.MenuItem
                label="Unholy Multi-Greet"
                id="gsp-multi"
            >
                {WELCOME_STICKERS.map(sticker => {
                    const checked = multiGreetChoices.some(s => s === sticker.id);

                    return (
                        <Menu.MenuCheckboxItem
                            key={sticker.id}
                            id={"gsp-m" + sticker.id}
                            label={sticker.description.split(" ")[0]}
                            checked={checked}
                            icon={checked ? CHECK : undefined}
                            disabled={!checked && multiGreetChoices.length >= 3}
                            action={() => {
                                s.multiGreetChoices = checked
                                    ? multiGreetChoices.filter(s => s !== sticker.id)
                                    : [...multiGreetChoices, sticker.id];
                            }}
                        />
                    );
                })}

                <Menu.MenuItem
                    id="gsp-multi-send"
                    label="Send Greets"
                    freshMessageAction
                    action={() => greet(channel, message, multiGreetChoices.slice(0, 3))}
                    disabled={multiGreetChoices.length === 0}
                />
            </Menu.MenuItem>
        )
    ];
}

// Where Discord shows the Wave button: a join message by someone else that you can reply to.
function canGreet(message: any, channel: any) {
    if (message?.type !== USER_JOIN || message.deleted) return false;
    // An unknown author may be you: Discord shows no Wave button on your own join.
    if (!message.author?.id || message.author.id === UserStore.getCurrentUser()?.id) return false;
    if (channel?.guild_id && !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) return false;
    return true;
}

export default definePlugin({
    name: "GreetStickerPicker",
    description: "Allows you to use any greet sticker instead of only the random one, from a join message's context menu (Phoenix's 'Wave to say hi!' button takes no right-click)",
    tags: ["Emotes", "Customisation"],
    authors: [Devs.Ven],
    privacy: [],
    security: [],

    settings,

    contextMenus: {
        message(children, props) {
            // The menu's message is MessageLogger's cached copy; when that lacks the type (or the
            // author), Cinder's MessageStore has the message as Discord sent it.
            let { message } = props;
            if (message?.type === undefined || !message.author) {
                const stored = MessageStore.getMessage(message?.channel_id, message?.id);
                if (stored) message = { ...stored, ...message, type: message?.type ?? stored.type, author: message?.author ?? stored.author };
            }
            const channel = ChannelStore.getChannel(message?.channel_id) ?? { id: message?.channel_id, guild_id: message?.guild_id };
            if (!channel.id || !canGreet(message, channel)) return;
            children.push(<Menu.MenuGroup>{GreetMenu({ channel, message })}</Menu.MenuGroup>);
        }
    },
});
