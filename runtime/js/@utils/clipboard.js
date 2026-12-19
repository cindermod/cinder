/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/clipboard.ts
import { Clipboard, Toasts } from "@webpack/common";
export function copyToClipboard(text) { return Clipboard.copy(text); }
export function copyWithToast(text, toastMessage = "Copied to clipboard!") {
    Clipboard.copy(text);
    Toasts.show({ message: toastMessage, type: Toasts.Type.SUCCESS, id: Toasts.genId() });
}
