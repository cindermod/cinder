/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's AddAttachments (Devs.Lumap).
 *
 * Vencord adds an "Add Attachments" button to the hover bar of your own messages and takes files
 * pasted while editing. Phoenix has neither a hover bar Cinder can add to nor a paste event, so it
 * is a message menu item on your own messages: it opens the Windows file picker and adds the file
 * to the message, keeping its current attachments, through Discord's upload flow (@api/Upload) as
 * Vencord does. Repeat it to add more (up to Discord's 10 per message). Progress and errors are
 * shown in a notification.
 */

import { showNotification } from "@api/Notifications";
import { addFilesToMessage, fetchMessage, openFile, uploadSession } from "@api/Upload";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { ChannelStore, Menu, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

const logger = new Logger("AddAttachments");
const MAX = 10;

function canAddAttachments(message: any) {
    if (!message?.id || !message.channel_id) return false;
    if (message.author?.id !== UserStore.getCurrentUser()?.id) return false;
    if (message.type != null && message.type !== 0 && message.type !== 19) return false;   // DEFAULT, REPLY
    if ((message.flags ?? 0) & (1 << 13)) return false;                                 // IS_VOICE_MESSAGE
    if ((message.attachments?.length ?? 0) >= MAX) return false;
    const channel = ChannelStore.getChannel(message.channel_id);
    return !channel?.guild_id || PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
}

async function chooseAttachment(channelId: string, messageId: string, current: () => boolean) {
    if (!current()) return;
    let file;
    try {
        file = await openFile({ title: "Add an attachment" });
    } catch (e: any) {
        if (!current()) return;
        showNotification({ title: "Add Attachments", body: String(e?.message ?? e) });
        return;
    }
    if (!current() || !file) return;
    try {
        const msg = await fetchMessage(channelId, messageId);
        if (!current() || msg?.author?.id !== UserStore.getCurrentUser()?.id) return;
        if ((msg?.attachments?.length ?? 0) >= MAX) {
            showNotification({ title: "Add Attachments", body: "You cannot add more attachments to this message." });
            return;
        }
        showNotification({ title: "Add Attachments", body: `Uploading ${file.name}, this can take a while...` });
        await addFilesToMessage(channelId, messageId, [file]);
        if (!current()) return;
        showNotification({ title: "Add Attachments", body: "Attachment added successfully!" });
    } catch (e: any) {
        if (!current()) return;
        logger.error("adding the attachment failed:", e);
        showNotification({ title: "Add Attachments", body: `Could not add the attachment${e?.body?.message ? `: ${e.body.message}` : ""}` });
    }
}

export default definePlugin({
    name: "AddAttachments",
    description: "Allows you to add new attachments while editing messages",
    authors: [Devs.Lumap],
    privacy: [],
    security: [],

    contextMenus: {
        message(children, { message }) {
            const current = uploadSession();
            if (!current() || !canAddAttachments(message)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-add-attachments"
                    label="Add Attachments"
                    icon="Upload"
                    action={() => chooseAttachment(message.channel_id, message.id, current)}
                />
            );
        },
    },
});
