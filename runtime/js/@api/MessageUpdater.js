/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's MessageUpdater: re-render a message with changed fields. On Phoenix this hands it a
// MESSAGE_UPDATE built from the message as Discord sent it.
import { FluxDispatcher } from "@webpack/common";
import { MessageStore } from "cinder/stores";

export function updateMessage(channelId, messageId, fields) {
    const raw = MessageStore.getRawMessage(channelId, messageId);
    if (!raw) return;
    FluxDispatcher.dispatch({ type: "MESSAGE_UPDATE", message: { ...raw, ...fields } });
}
