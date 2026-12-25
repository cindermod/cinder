/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/clipboard.ts
import { Clipboard, Toasts } from "@webpack/common";
export function copyToClipboard(text) { return Clipboard.copy(text); }
// The toast comes once the text is there (Clipboard.copy says when it isn't).
export function copyWithToast(text, toastMessage = "Copied to clipboard!") {
    const say = ok => { if (ok) Toasts.show({ message: toastMessage, type: Toasts.Type.SUCCESS, id: Toasts.genId() }); };
    const r = Clipboard.copy(text);
    return r?.then ? r.then(say) : say(r);
}
