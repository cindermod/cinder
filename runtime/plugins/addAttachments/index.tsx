/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's AddAttachments (Devs.Lumap).
 *
 * Vencord adds an "Add Attachments" button to the hover bar of your own messages and takes files
 * pasted while editing. Phoenix has no paste event for plugins, and where its bar takes no plugin buttons
 * (@api/MessagePopover) this is a message menu item. It opens the system's file picker and adds the file
 * to the message, keeping its current attachments, through Discord's upload flow (@api/Upload) as
 * Vencord does. Repeat it to add more (up to Discord's 10 per message). Progress and errors are
 * shown in a notification.
 */

import { messagePopoverWorks } from "@api/MessagePopover";
import { showNotification } from "@api/Notifications";
import { addFilesToMessage, MAX_ATTACHMENTS, openFile, uploadSession } from "@api/Upload";
import { PhoenixIcon } from "@components/PhoenixIcon";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { ChannelStore, Menu, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

const logger = new Logger("AddAttachments");

let generation = 0;

function canAttach(channelId: string) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || !PermissionStore.canSendMessages(channel)) return false;
    return channel.isPrivate() || PermissionStore.can(PermissionsBits.ATTACH_FILES, channel);
}

function canAddAttachments(message: any) {
    if (!message?.id || !message.channel_id) return false;
    if (message.author?.id !== UserStore.getCurrentUser()?.id) return false;
    if (message.type != null && message.type !== 0 && message.type !== 19) return false;   // DEFAULT, REPLY
    if ((message.flags ?? 0) & (1 << 13)) return false;                                 // IS_VOICE_MESSAGE
    return (message.attachments?.length ?? 0) < MAX_ATTACHMENTS;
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
        showNotification({ title: "Add Attachments", body: `Uploading ${file.name}, this can take a while...` });
        await addFilesToMessage(channelId, messageId, [file], current);
        if (!current()) return;
        showNotification({ title: "Add Attachments", body: "Attachment added successfully!" });
    } catch (e: any) {
        if (!current()) return;
        if (e instanceof RangeError) {
            showNotification({ title: "Add Attachments", body: "You cannot add more attachments to this message." });
            return;
        }
        logger.error("adding the attachment failed:", e);
        showNotification({ title: "Add Attachments", body: `Could not add the attachment${e?.body?.message ? `: ${e.body.message}` : ""}` });
    }
}

// Opens the picker for this message, or undefined where nothing can be added to it.
function chooser(message: any) {
    if (!canAddAttachments(message)) return;
    const channelId = message.channel_id, messageId = message.id;
    const session = uploadSession(), started = generation;
    const current = () => started === generation && session() && canAttach(channelId);
    return current() ? () => chooseAttachment(channelId, messageId, current) : undefined;
}

const UploadIcon = ({ width = 20 }: { width?: number; }) => <PhoenixIcon name="Upload" size={width} />;

export default definePlugin({
    name: "AddAttachments",
    description: "Adds a button to your messages that adds new attachments to them",
    authors: [Devs.Lumap],
    privacy: [],
    security: [],

    stop() {
        generation++;
    },

    contextMenus: {
        message(children, { message }) {
            const choose = messagePopoverWorks() ? undefined : chooser(message);
            if (!choose) return;
            children.push(
                <Menu.MenuItem
                    id="vc-add-attachments"
                    label="Add Attachments"
                    icon="Upload"
                    freshMessageAction
                    action={choose}
                />
            );
        },
    },

    messagePopoverButton: {
        icon: UploadIcon,
        render(message) {
            const choose = chooser(message);
            return choose ? { label: "Add Attachments", icon: UploadIcon, onClick: choose } : null;
        },
    },
});
