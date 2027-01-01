/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's JumpToTop (Devs.Kaerion): an up arrow before the buttons at the top of
 * the channel, as Vencord. Where Cinder has no place there (@api/HeaderBar), it is in the chat bar. It opens the channel at its first message through Phoenix's discord://
 * handler (MessageActions.jumpToMessage, __native.navigate). The first message is looked up over
 * REST (after 0, limit 1); if that fails, the channel's own id is used, as Vencord jumps.
 * Not in forum posts, as in Vencord.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { ChannelToolbarButton, channelToolbarWorks, HeaderBarButtonFactory } from "@api/HeaderBar";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelStore, MessageActions, RestAPI, SelectedChannelStore } from "@webpack/common";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, shownChannelId } from "cinder/stores";

export async function firstMessageId(channelId: string): Promise<string> {
    try {
        const r = await RestAPI.get({ url: `/channels/${channelId}/messages`, query: { after: "0", limit: 1 } });
        const first = Array.isArray(r?.body) ? r.body[0] : undefined;
        if (first?.channel_id != null && first.channel_id !== channelId) return channelId;
        const id = first?.id;
        if (typeof id === "string" && /^\d{1,20}$/.test(id)) return id;
    } catch { }
    return channelId;
}

let request = 0;
let unsubscribe: (() => void) | undefined;

function cancel() {
    request++;
}

// The header's button is for the open channel, the one in the message bar for the chat in use (a thread beside it).
function current(id: string) {
    const channel = ChannelStore.getChannel(id);
    return accountCertain() && [SelectedChannelStore.getChannelId(), shownChannelId()].includes(id) && !!channel && !channel.isForumPost?.();
}

export async function jumpToTop(channelId: string) {
    if (!current(channelId)) return;
    const login = currentLogin(), mine = ++request, inUse = shownChannelId();
    const messageId = await firstMessageId(channelId);
    if (mine !== request || login !== currentLogin() || inUse !== shownChannelId() || !current(channelId)) return;
    MessageActions.jumpToMessage({
        channelId,
        messageId,
        flash: false,
        jumpType: "INSTANT"
    });
}

const UpArrowIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg width={width} height={height} viewBox="0 0 24 24" color="var(--interactive-normal, #b5bac1)">
        <path fill="currentColor" d="M12 3.5 4.3 11.2l1.4 1.4L11 7.3V20.5h2V7.3l5.3 5.3 1.4-1.4L12 3.5Z" />
    </svg>
);

const HeaderButton: HeaderBarButtonFactory = ({ channel }) => {
    if (channel.isForumPost?.()) return null;
    const login = currentLogin();
    return <ChannelToolbarButton tooltip="Jump To Top" icon={UpArrowIcon} onClick={() => { if (login === currentLogin()) void jumpToTop(channel.id); }} />;
};

const JumpButton: ChatBarButtonFactory = ({ isMainChat, channel }) => {
    if (channelToolbarWorks() || !isMainChat || !channel || channel.isForumPost?.()) return null;
    const login = currentLogin();
    return (
        <ChatBarButton tooltip="Jump To Top" onClick={() => { if (login === currentLogin()) void jumpToTop(channel.id); }}>
            <UpArrowIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "JumpToTop",
    description: "Adds a button to jump to the first message in a channel",
    authors: [Devs.Kaerion],
    privacy: [],
    security: [],
    tags: ["Chat", "Utility"],
    start() {
        unsubscribe = onAccountsChange(() => { if (!accountCertain()) cancel(); });
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        cancel();
    },
    flux: {
        READY: cancel,
        LOGOUT: cancel,
        RESUMED: cancel,
        CHANNEL_SELECT: cancel,
    },
    headerBarButton: { icon: UpArrowIcon, render: HeaderButton },
    chatBarButton: { icon: UpArrowIcon, render: JumpButton },
});
