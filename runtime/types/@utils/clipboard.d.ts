/** Puts a text on the clipboard. Tells the person itself when that fails; `await` it to know. */
export function copyToClipboard(text: string): boolean | Promise<boolean>;
/** The same, and a short message when it is there. */
export function copyWithToast(text: string, toastMessage?: string): void | Promise<void>;
