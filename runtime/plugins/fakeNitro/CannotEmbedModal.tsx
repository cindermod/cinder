/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ConfirmModal } from "@components/ConfirmModal";
import { openModal } from "@utils/modal";

// Vencord's CannotEmbedNoticeModal. There "Send Anyway" sends the message. Cinder can't press Enter
// for the user (it sees the text, not the files or the reply), so here it lets the next Enter through.
function CannotEmbedModal({ settings, onAllow, modalProps }: any) {
    const s = settings.use(["disableEmbedPermissionCheck"]);
    return (
        <ConfirmModal
            {...modalProps}
            title="Hold on!"
            subtitle="Your message contains a FakeNitro emoji, but you do not have permissions to embed links in the current channel. Everybody there would see a link only. Your message is still in the message box. To send it anyway, press Enter again."
            confirmText="Let it through"
            cancelText="Cancel"
            variant="primary"
            onConfirm={onAllow}
            checkboxProps={{
                checked: s.disableEmbedPermissionCheck === true,
                onChange: (checked: boolean) => s.disableEmbedPermissionCheck = checked
            }}
        />
    );
}

export const openCannotEmbedModal = (settings: any, onAllow: () => void, onCloseCallback: () => void) =>
    openModal((modalProps: any) => <CannotEmbedModal {...{ settings, onAllow, modalProps }} />, { onCloseCallback });
