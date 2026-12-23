/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/promptToRestart.tsx. Cinder can't restart Discord for a plugin, so this only says it.
import { ConfirmModal } from "@components/ConfirmModal";
import { openModal } from "@utils/modal";

export function promptToRestart(type, { title = "Restart Required", subtitle = "A restart is required to apply this change", ...props } = {}) {
    openModal(modal => globalThis.__cinder.h(ConfirmModal, { variant: "primary", ...modal, ...props, title, subtitle, confirmText: "OK", cancelText: "Later" }));
}
