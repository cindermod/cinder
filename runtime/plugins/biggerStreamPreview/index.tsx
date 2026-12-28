/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BiggerStreamPreview (Devs.phil).
 * "View Stream Preview" opens the picture in a Cinder window. The user can choose
 * Open in Browser from there. Phoenix only offers this action on the user menu.
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import { openImageModal } from "@utils/discord";
import definePlugin from "@utils/types";
import type { Stream } from "@vencord/discord-types";
import { ApplicationStreamingStore, ApplicationStreamPreviewStore, Menu, VoiceStateStore } from "@webpack/common";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin } from "cinder/stores";

let pending: (() => boolean) | undefined;
let unsubscribe: (() => void) | undefined;

function discardIfGone() {
    if (pending && !pending()) pending = undefined;
}

export const handleViewPreview = async ({ guildId, channelId, ownerId }: Stream) => {
    const login = currentLogin();
    const sessionId = VoiceStateStore.getVoiceState(guildId, ownerId)?.sessionId;
    const current = () => {
        const voice = VoiceStateStore.getVoiceState(guildId, ownerId);
        return accountCertain() && login === currentLogin() && !!voice?.selfStream
            && voice.channelId === channelId && voice.sessionId === sessionId;
    };
    if (!current()) return;
    pending = current;
    const previewUrl = await ApplicationStreamPreviewStore.getPreviewURL(guildId, channelId, ownerId);
    if (pending !== current) return;
    pending = undefined;
    if (!previewUrl || !current()) return;

    openImageModal({
        url: previewUrl,
        height: 720,
        width: 1280
    });
};

export const addViewStreamContext: NavContextMenuPatchCallback = (children, { userId }: { userId: string; }) => {
    const stream = ApplicationStreamingStore.getAnyStreamForUser(userId);
    if (!stream) return;

    const streamPreviewItem = (
        <Menu.MenuItem
            label="View Stream Preview"
            id="view-stream-preview"
            icon="ScreenStream"
            freshNavAction action={() => stream && handleViewPreview(stream)}
            disabled={!stream}
        />
    );

    children.push(<Menu.MenuSeparator />, streamPreviewItem);
};

export const userContextPatch: NavContextMenuPatchCallback = (children, { user }: any) => {
    if (user) return addViewStreamContext(children, { userId: user.id });
};

export default definePlugin({
    name: "BiggerStreamPreview",
    description: "This plugin allows you to enlarge stream previews",
    tags: ["Media", "Appearance"],
    authors: [Devs.phil],
    privacy: [],
    security: [],
    uses: ["image.paint"],
    start() {
        unsubscribe = onAccountsChange(discardIfGone);
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        pending = undefined;
    },
    flux: {
        VOICE_STATE_UPDATE: discardIfGone,
        PASSIVE_UPDATE_V2: discardIfGone,
    },
    contextMenus: {
        "user-context": userContextPatch
    }
});
