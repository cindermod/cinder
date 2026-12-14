// Vencord: src/utils/clipboard.ts
import { Clipboard, Toasts } from "@webpack/common";
export function copyToClipboard(text) { return Clipboard.copy(text); }
export function copyWithToast(text, toastMessage = "Copied to clipboard!") {
    Clipboard.copy(text);
    Toasts.show({ message: toastMessage, type: Toasts.Type.SUCCESS, id: Toasts.genId() });
}
