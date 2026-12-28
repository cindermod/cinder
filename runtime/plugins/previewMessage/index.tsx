/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's PreviewMessage (Devs.Aria).
 * The chat bar button (shown while the message box has text) shows your message as a message only
 * you see; nothing is sent. Cinder reads the message box through DraftStore (ui/ui_inject.cpp).
 * Not here: attachments (Cinder cannot read Phoenix's pending uploads). Cinder extra: /preview
 * <message> does the same from the message box.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { ApplicationCommandInputType, RequiredMessageOption, sendBotMessage } from "@api/Commands";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { DraftStore, DraftType, UserStore, useStateFromStores } from "@webpack/common";
import { accountCertain, currentLogin, shownChannelId } from "cinder/stores";

const getDraft = (channelId: string) => DraftStore.getDraft(channelId, DraftType.ChannelMessage);

function me() {
    const u = UserStore.getCurrentUser();
    return u && {
        id: u.id, username: u.username, global_name: u.globalName ?? u.global_name ?? null,
        discriminator: u.discriminator ?? "0", avatar: u.avatar ?? null, bot: false,
    };
}

function preview(channelId: string, content: string) {
    if (!content || !accountCertain() || shownChannelId() !== channelId) return;
    const author = me();
    if (author && author.id === currentLogin()?.id) sendBotMessage(channelId, { content, author });
}

const PreviewIcon = ({ height = 20, width = 20 }: { height?: number; width?: number; }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} fillRule="evenodd" style={{ scale: "1.096" }} color="var(--interactive-normal, #b5bac1)">
        <path fill="currentColor" d="M22.89 11.7c.07.2.07.4 0 .6C22.27 13.9 19.1 21 12 21c-7.11 0-10.27-7.11-10.89-8.7a.83.83 0 0 1 0-.6C1.73 10.1 4.9 3 12 3c7.11 0 10.27 7.11 10.89 8.7Zm-4.5-3.62A15.11 15.11 0 0 1 20.85 12c-.38.88-1.18 2.47-2.46 3.92C16.87 17.62 14.8 19 12 19c-2.8 0-4.87-1.38-6.39-3.08A15.11 15.11 0 0 1 3.15 12c.38-.88 1.18-2.47 2.46-3.92C7.13 6.38 9.2 5 12 5c2.8 0 4.87 1.38 6.39 3.08ZM15.56 11.77c.2-.1.44.02.44.23a4 4 0 1 1-4-4c.21 0 .33.25.23.44a2.5 2.5 0 0 0 3.32 3.32Z" />
    </svg>
);

const PreviewButton: ChatBarButtonFactory = ({ isAnyChat, isEmpty, channel: { id: channelId } }) => {
    const login = currentLogin();
    const here = () => currentLogin() === login && accountCertain() && shownChannelId() === channelId;
    const draft = useStateFromStores([DraftStore], () => here() ? getDraft(channelId) : "", [channelId, login]);

    if (!isAnyChat || !here()) return null;

    const hasContent = !isEmpty && draft?.length > 0;
    if (!hasContent) return null;

    return (
        <ChatBarButton tooltip="Preview Message" onClick={() => {
            if (here()) preview(channelId, getDraft(channelId));
        }}>
            <PreviewIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "PreviewMessage",
    description: "Lets you preview your message before sending it.",
    tags: ["Chat", "Utility"],
    authors: [Devs.Aria],
    requires: ["gateway.inject", "composer.text"],
    uses: ["image.paint"],
    privacy: [],
    security: [],

    chatBarButton: {
        icon: PreviewIcon,
        render: PreviewButton
    },

    commands: [{
        name: "preview",
        description: "Shows your message as it would look, only to you",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [RequiredMessageOption],
        execute(args: any[], { channel }: any) {
            preview(channel.id, args[0]?.value ?? "");
        },
    }],
});
