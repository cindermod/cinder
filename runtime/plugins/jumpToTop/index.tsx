/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's JumpToTop (Devs.Kaerion). Vencord puts an up arrow in the channel
 * header's toolbar; Phoenix's header has no plugin slot, so the button sits in the chat bar, in the
 * same channel view. It opens the channel at its first message through Phoenix's discord://
 * handler (MessageActions.jumpToMessage, __native.navigate). The first message is looked up over
 * REST (after 0, limit 1); if that fails, the channel's own id is used, as Vencord jumps.
 * Not in forum posts, as in Vencord.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelStore, MessageActions, RestAPI, SelectedChannelStore } from "@webpack/common";

export async function firstMessageId(channelId: string): Promise<string> {
    try {
        const r = await RestAPI.get({ url: `/channels/${channelId}/messages`, query: { after: "0", limit: 1 } });
        const id = Array.isArray(r?.body) ? r.body[0]?.id : undefined;
        if (typeof id === "string" && /^\d{1,20}$/.test(id)) return id;
    } catch { }
    return channelId;
}

export async function jumpToTop(channelId: string) {
    MessageActions.jumpToMessage({
        channelId,
        messageId: await firstMessageId(channelId),
        flash: false,
        jumpType: "INSTANT"
    });
}

const UpArrowIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg width={width} height={height} viewBox="0 0 24 24" color="currentColor">
        <path fill="currentColor" d="M12 3.5 4.3 11.2l1.4 1.4L11 7.3V20.5h2V7.3l5.3 5.3 1.4-1.4L12 3.5Z" />
    </svg>
);

const JumpButton: ChatBarButtonFactory = ({ isMainChat }) => {
    const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    if (!isMainChat || !channel || channel.isForumPost?.()) return null;
    return (
        <ChatBarButton tooltip="Jump to Top" onClick={() => jumpToTop(channel.id)}>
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
    chatBarButton: { icon: UpArrowIcon, render: JumpButton },
});
